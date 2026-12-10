"""EverDriven schedule connector for Martech.

Pulls the "all runs" CSV from the EverDriven Service Provider portal and hands
it to Martech's /upload-schedule endpoint. Martech owns everything downstream
(history, reminders, alerts); this worker only fetches the file.

Why a worker at all: EverDriven has no provider API, and its login (Microsoft
Azure AD B2C) rejects datacenter IPs, so the fetch has to run from a machine
on a residential/office connection. It runs in Docker on a Vivo-controlled
host — never on an employee's computer.

Design (inherited from the dispatch bot's proven office-PC sync): a PERSISTENT
browser profile. A person signs in once through a remote view of the browser
(`login` mode); scheduled runs reuse that session. The worker never stores or
types the EverDriven password.

Modes:
    python sync.py login   # headed browser on the virtual display; a person signs
                           # in through noVNC. Saves the session once the schedule
                           # table is visible.
    python sync.py once    # one fetch + upload, then exit
    python sync.py loop    # fetch every SYNC_EVERY_MINUTES inside the PT window

Config (environment):
    UPLOAD_URL           e.g. https://platform.govivo.ai
    UPLOAD_PASSWORD      must match Martech's DISPATCH_UPLOAD_PASSWORD
    SYNC_EVERY_MINUTES   default 10
    WINDOW_START_HOUR    default 5   (America/Los_Angeles)
    WINDOW_END_HOUR      default 19  (America/Los_Angeles, exclusive)
    DATA_DIR             default /data (profile, status.json, last_runs.csv)
"""
from __future__ import annotations

import datetime as dt
import json
import os
import pathlib
import re
import subprocess
import sys
import time
from zoneinfo import ZoneInfo

SCHEDULE_URL = "https://sp.everdriven.com/schedule"
DOWNLOAD_RE = re.compile(r"Download all runs as", re.I)
PT = ZoneInfo("America/Los_Angeles")

DATA_DIR = pathlib.Path(os.environ.get("DATA_DIR", "/data"))
PROFILE_DIR = DATA_DIR / "profile"
STATUS_FILE = DATA_DIR / "status.json"

EXIT_OK, EXIT_CONFIG, EXIT_NEEDS_LOGIN, EXIT_EMPTY, EXIT_UPLOAD = 0, 2, 3, 4, 5


def log(msg: str) -> None:
    print(f"[{dt.datetime.now(PT):%Y-%m-%d %H:%M:%S %Z}] {msg}", flush=True)


def write_status(**fields) -> None:
    """Small JSON file the host (and later Martech) can read to see health."""
    try:
        current = json.loads(STATUS_FILE.read_text()) if STATUS_FILE.exists() else {}
    except Exception:
        current = {}
    current.update(fields)
    current["updated_at"] = dt.datetime.now(PT).isoformat()
    STATUS_FILE.write_text(json.dumps(current, indent=2))


def clear_singleton_locks() -> None:
    """A killed run can leave Chromium's profile locks behind; the next launch
    would refuse the profile without this."""
    for name in ("SingletonLock", "SingletonSocket", "SingletonCookie"):
        try:
            (PROFILE_DIR / name).unlink()
        except FileNotFoundError:
            pass


def launch(p, headless: bool):
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    clear_singleton_locks()
    return p.chromium.launch_persistent_context(
        str(PROFILE_DIR),
        headless=headless,
        accept_downloads=True,
        viewport={"width": 1600, "height": 900},
        args=["--window-size=1600,900", "--disable-dev-shm-usage"],
    )


def on_schedule(page) -> bool:
    try:
        return (page.locator('input[placeholder*="Driver MDD"]').count() > 0
                or page.get_by_role("button", name=DOWNLOAD_RE).count() > 0)
    except Exception:
        return False


# ── login ────────────────────────────────────────────────────────────────────
def run_login() -> int:
    from playwright.sync_api import sync_playwright

    wait_minutes = int(os.environ.get("LOGIN_WAIT_MINUTES", "20"))
    with sync_playwright() as p:
        ctx = launch(p, headless=False)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        page.goto(SCHEDULE_URL)
        log(f"Browser open on the virtual display. Sign in through noVNC within {wait_minutes} min.")
        log("Tick 'Stay signed in' if Microsoft offers it. The session is saved once the schedule shows.")
        deadline = time.time() + wait_minutes * 60
        ok = False
        while time.time() < deadline:
            if on_schedule(page):
                ok = True
                break
            page.wait_for_timeout(3000)
        if ok:
            # Give the portal a moment to persist its tokens before closing.
            page.wait_for_timeout(8000)
            log("Schedule visible: session saved.")
            write_status(session="ok", last_login=dt.datetime.now(PT).isoformat())
        else:
            log("Timed out waiting for the schedule; nothing saved as signed in.")
        ctx.close()
    return EXIT_OK if ok else EXIT_NEEDS_LOGIN


# ── one fetch ────────────────────────────────────────────────────────────────
def fetch_csv() -> tuple[int, bytes]:
    from playwright.sync_api import sync_playwright

    data = b""
    with sync_playwright() as p:
        ctx = launch(p, headless=True)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()
        page.set_default_timeout(30000)
        try:
            page.goto(SCHEDULE_URL, wait_until="domcontentloaded", timeout=60000)

            # The portal may bounce through B2C redirects while it silently
            # refreshes the session. Wait for the schedule, or a real sign-in form.
            signed_in = needs_login = False
            deadline = time.time() + 90
            while time.time() < deadline:
                if on_schedule(page):
                    signed_in = True
                    break
                url = (page.url or "").lower()
                on_ms = "b2clogin.com" in url or "login.microsoftonline" in url
                if on_ms:
                    # "Pick an account" screen: choose the saved tile (no password involved).
                    try:
                        tiles = page.locator('#tilesHolder [role="button"], div.table[role="button"], '
                                             'div.tile, [data-test-id="accountTile"]')
                        for i in range(tiles.count()):
                            t = tiles.nth(i)
                            txt = (t.inner_text(timeout=1000) or "").lower()
                            if "another account" not in txt and "use another" not in txt:
                                log("Account picker shown; selecting the saved account.")
                                t.click(timeout=3000)
                                page.wait_for_timeout(3000)
                                break
                        else:
                            pass
                    except Exception:
                        pass
                    try:
                        if page.locator('input[type="password"], #password').count() > 0:
                            needs_login = True
                            break
                    except Exception:
                        pass
                page.wait_for_timeout(2000)

            if not signed_in:
                try:
                    page.screenshot(path=str(DATA_DIR / "debug_last.png"), full_page=True)
                except Exception:
                    pass
                if needs_login:
                    log("Session expired: the portal is asking for a sign-in. Run login mode.")
                    return EXIT_NEEDS_LOGIN, b""
                log(f"Schedule did not load in time (url={page.url!r}).")
                return EXIT_EMPTY, b""

            dl = page.locator('button[aria-label*="Download all runs" i], button:has-text("Download all runs")')
            end = time.time() + 75
            while time.time() < end and dl.count() == 0:
                page.wait_for_timeout(1500)
            if dl.count() == 0:
                page.screenshot(path=str(DATA_DIR / "debug_last.png"), full_page=True)
                log("No 'Download all runs' button (likely no runs today).")
                return EXIT_EMPTY, b""

            # Select every status so cancelled/no-show trips come along too. The
            # current portal already exports every status by default and has no
            # such filter button, so only touch it when it exists.
            status_btn = page.get_by_role("button", name="Status", exact=True)
            try:
                if status_btn.count() == 0:
                    raise LookupError("no Status filter on this portal version")
                status_btn.first.click(timeout=15000)
                page.wait_for_timeout(700)
                page.get_by_text("Select All", exact=True).first.click(timeout=8000)
                page.wait_for_timeout(400)
                page.keyboard.press("Escape")
                page.wait_for_timeout(800)
            except LookupError:
                pass
            except Exception as exc:  # noqa: BLE001
                log(f"WARN: could not select all statuses ({exc}); continuing.")

            with page.expect_download(timeout=60000) as d:
                dl.first.click(timeout=20000)
            path = DATA_DIR / "last_runs.csv"
            d.value.save_as(str(path))
            data = path.read_bytes()
            log(f"Downloaded {len(data)} bytes from EverDriven.")
        finally:
            ctx.close()
    return EXIT_OK, data


def upload(data: bytes) -> int:
    import requests

    url = os.environ.get("UPLOAD_URL", "").rstrip("/")
    pw = os.environ.get("UPLOAD_PASSWORD", "")
    resp = requests.post(f"{url}/upload-schedule", data={"password": pw},
                         files={"file": ("runs.csv", data, "text/csv")}, timeout=120)
    summary = re.sub(r"<[^>]+>", " ", resp.text)
    summary = " ".join(summary.split())[-200:]
    log(f"Upload HTTP {resp.status_code}: {summary}")
    return EXIT_OK if resp.status_code == 200 else EXIT_UPLOAD


def run_once() -> int:
    if not os.environ.get("UPLOAD_URL") or not os.environ.get("UPLOAD_PASSWORD"):
        log("ERROR: UPLOAD_URL and UPLOAD_PASSWORD are required.")
        return EXIT_CONFIG
    code, data = fetch_csv()
    if code == EXIT_OK:
        if len(data) < 20:
            log("Downloaded file looks empty; not uploading.")
            code = EXIT_EMPTY
        else:
            code = upload(data)
    now = dt.datetime.now(PT).isoformat()
    if code == EXIT_OK:
        write_status(session="ok", last_success=now, last_result="ok", consecutive_failures=0)
    else:
        prev = 0
        try:
            prev = int(json.loads(STATUS_FILE.read_text()).get("consecutive_failures", 0))
        except Exception:
            pass
        write_status(last_attempt=now, consecutive_failures=prev + 1,
                     last_result={EXIT_NEEDS_LOGIN: "needs_login", EXIT_EMPTY: "no_data",
                                  EXIT_UPLOAD: "upload_failed", EXIT_CONFIG: "config"}.get(code, f"exit_{code}"),
                     **({"session": "expired"} if code == EXIT_NEEDS_LOGIN else {}))
    return code


# ── loop ─────────────────────────────────────────────────────────────────────
def in_window(now: dt.datetime) -> bool:
    start = int(os.environ.get("WINDOW_START_HOUR", "5"))
    end = int(os.environ.get("WINDOW_END_HOUR", "19"))
    return start <= now.hour < end


def run_loop() -> int:
    every = max(5, int(os.environ.get("SYNC_EVERY_MINUTES", "10")))
    max_run = int(os.environ.get("SYNC_MAX_SECONDS", "360"))
    log(f"Loop started: every {every} min, {os.environ.get('WINDOW_START_HOUR', '5')}-"
        f"{os.environ.get('WINDOW_END_HOUR', '19')} PT.")
    while True:
        now = dt.datetime.now(PT)
        if in_window(now):
            # Each run in its own process: a stuck browser is killed by the
            # timeout instead of freezing the loop.
            try:
                subprocess.run([sys.executable, __file__, "once"], timeout=max_run, check=False)
            except subprocess.TimeoutExpired:
                log(f"Run exceeded {max_run}s and was killed.")
                write_status(last_attempt=dt.datetime.now(PT).isoformat(), last_result="timeout")
        # Sleep to the next slot boundary (…:00, …:10, …:20 for every=10).
        now = dt.datetime.now(PT)
        nxt = (now.replace(second=0, microsecond=0)
               + dt.timedelta(minutes=every - now.minute % every))
        time.sleep(max(30, (nxt - now).total_seconds()))


def main() -> int:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    mode = sys.argv[1].lower() if len(sys.argv) > 1 else "loop"
    if mode == "login":
        return run_login()
    if mode == "once":
        return run_once()
    return run_loop()


if __name__ == "__main__":
    sys.exit(main())
