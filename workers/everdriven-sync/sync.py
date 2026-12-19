"""EverDriven schedule connector for Martech.

Downloads the "all runs" CSV from the EverDriven Service Provider portal and
hands it to Martech. Martech owns everything else: WHEN to download (each
client's schedule and window live in Martech → Dispatch → Portal connector),
the history, the alerts. This worker only fetches the file when told to.

Why a worker at all: EverDriven has no provider API, and its login (Microsoft
Azure AD B2C) rejects datacenter IPs, so the fetch has to run from a machine
on a residential/office connection. It runs in Docker on a Vivo-controlled
host — never on an employee's computer.

How it talks to Martech (token in `Authorization: Bearer`, which also says
which client this connector feeds):
    POST /api/connectors/everdriven/poll    every ~20 s: heartbeat + "anything to do?"
    POST /api/connectors/everdriven/runs    the CSV for the job it was given
    POST /api/connectors/everdriven/report  why a job couldn't be done
    POST /api/connectors/everdriven/data    a dataset Martech asked for (drivers,
                                            routes, offers, runs), read from the
                                            portal's own GraphQL API with the
                                            page's session — read-only, no rider
                                            names or contacts are requested
    POST /api/connectors/everdriven/lookup  ONE run a person opened in Martech and
                                            asked to see in full (riders' names,
                                            home addresses), the same query the
                                            portal's run page makes. Martech shows
                                            it and doesn't keep it.

Session: a PERSISTENT browser profile. A person signs in once through a
remote view of the browser (`login` mode); downloads reuse that session. The
worker never stores or types the EverDriven password.

Modes:
    python sync.py login   # headed browser on the virtual display; a person signs
                           # in through noVNC. Saves the session once the schedule
                           # table is visible. (Stop the agent container first.)
    python sync.py agent   # default: poll Martech and run the downloads it asks for
    python sync.py once    # one download + upload right now, then exit (testing)
    python sync.py fetch   # internal: download only (used by agent/once in a subprocess)
    python sync.py data drivers,runs   # internal: read datasets into last_data.json
    python sync.py lookup 33021662     # internal: read runs in full into last_lookup.json

Config (environment):
    MARTECH_URL          e.g. https://platform.govivo.ai
    CONNECTOR_TOKEN      from Martech → Dispatch → Portal connector
    DATA_DIR             default /data (profile, status.json, last_runs.csv)
    FETCH_MAX_SECONDS    default 360 (a stuck browser is killed after this)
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

EXIT_OK, EXIT_CONFIG, EXIT_NEEDS_LOGIN, EXIT_EMPTY, EXIT_UPLOAD, EXIT_NO_RUNS, EXIT_NOT_LOADED = 0, 2, 3, 4, 5, 6, 7
VERSION = "2.3.0"
LAST_CSV = DATA_DIR / "last_runs.csv"
LAST_DATA = DATA_DIR / "last_data.json"
# A run looked up on demand. Holds riders' names and home addresses for a few
# seconds: deleted as soon as it is handed over (or fails).
LAST_LOOKUP = DATA_DIR / "last_lookup.json"
DRIVERS_URL = "https://sp.everdriven.com/drivers"
GRAPHQL_URL = "https://sp-api.everdriven.com/api/Graphql"

# Automatic sign-in. The portal's Microsoft (B2C) sign-in has no "stay signed
# in", so its session ends after about a day; with these set the agent signs
# in again by itself. At most one try an hour, and it stops after a few
# rejected tries so the account is never locked: then a person signs in once
# (login mode), which re-arms it. The password is never logged.
LOGIN_EMAIL = os.environ.get("EVERDRIVEN_EMAIL", "").strip()
LOGIN_PASSWORD = os.environ.get("EVERDRIVEN_PASSWORD", "")
AUTO_LOGIN_EVERY_S = 3600
AUTO_LOGIN_MAX_FAILURES = 3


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


def read_status() -> dict:
    try:
        return json.loads(STATUS_FILE.read_text()) if STATUS_FILE.exists() else {}
    except Exception:
        return {}


def auto_login_blocked() -> str | None:
    """Why an automatic sign-in must not be tried now, or None."""
    if not (LOGIN_EMAIL and LOGIN_PASSWORD):
        return "no EVERDRIVEN_EMAIL / EVERDRIVEN_PASSWORD in .env"
    st = read_status()
    fails = int(st.get("auto_login_failures") or 0)
    if fails >= AUTO_LOGIN_MAX_FAILURES:
        return f"paused after {fails} failed tries; sign in once in login mode to re-arm it"
    last = st.get("auto_login_attempt")
    if last:
        try:
            since = (dt.datetime.now(PT) - dt.datetime.fromisoformat(last)).total_seconds()
            if since < AUTO_LOGIN_EVERY_S:
                return f"last try was {int(since // 60)} min ago"
        except ValueError:
            pass
    return None


def auto_login(page) -> bool:
    """Fills the portal's sign-in form with the saved account. True once the
    portal takes it (the browser leaves Microsoft's page)."""
    blocked = auto_login_blocked()
    if blocked:
        log(f"Automatic sign-in skipped: {blocked}.")
        return False
    now = dt.datetime.now(PT).isoformat()
    write_status(auto_login_attempt=now)
    log("Session expired; signing in automatically.")
    reason = "the sign-in page didn't finish"
    try:
        page.fill("#email", LOGIN_EMAIL, timeout=10000)
        page.fill("#password", LOGIN_PASSWORD, timeout=10000)
        page.click("#next", timeout=10000)
    except Exception as e:
        reason = f"the sign-in form changed ({type(e).__name__})"
    else:
        deadline = time.time() + 45
        while time.time() < deadline:
            page.wait_for_timeout(1500)
            if "b2clogin.com" not in (page.url or "").lower():
                write_status(auto_login_failures=0, last_login=now, last_auto_login=now, session="ok")
                log("Signed in automatically.")
                return True
            try:
                err = page.locator(".error.pageLevel, .error.itemLevel.show")
                if err.count() and err.first.is_visible():
                    txt = (err.first.inner_text(timeout=1000) or "").strip().replace("\n", " ")
                    reason = f"the portal rejected it ({txt[:120] or 'no message'})"
                    break
                if page.locator('#verificationCode, input[id*="code" i], input[name*="code" i]').count():
                    reason = "the portal asked for a verification code"
                    break
            except Exception:
                # Accepted: the page is navigating back to the portal. Keep waiting.
                continue
    fails = int(read_status().get("auto_login_failures") or 0) + 1
    write_status(auto_login_failures=fails)
    try:
        page.screenshot(path=str(DATA_DIR / "debug_login.png"), full_page=True)
    except Exception:
        pass
    log(f"Automatic sign-in failed ({fails}/{AUTO_LOGIN_MAX_FAILURES}): {reason}.")
    return False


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
            # A person signed in: automatic sign-in is armed again.
            write_status(session="ok", last_login=dt.datetime.now(PT).isoformat(),
                         auto_login_failures=0, auto_login_attempt=None)
        else:
            log("Timed out waiting for the schedule; nothing saved as signed in.")
        ctx.close()
    return EXIT_OK if ok else EXIT_NEEDS_LOGIN


def wait_signed_in(page, ready) -> tuple[bool, bool]:
    """Waits for `ready(page)` while the portal settles its session. Returns
    (signed_in, needs_login). Picks the saved account on Microsoft's account
    picker (no password involved); a real password form means the session
    expired: then one automatic sign-in, if configured and allowed."""
    # The portal may bounce through B2C redirects while it silently
    # refreshes the session. Wait for the schedule, or a real sign-in form.
    signed_in = needs_login = tried_auto = False
    deadline = time.time() + 90
    while time.time() < deadline:
        if ready(page):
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
                    if not tried_auto and auto_login(page):
                        tried_auto = True
                        deadline = time.time() + 90  # the portal loads again after signing in
                        continue
                    needs_login = True
                    break
            except Exception:
                pass
        page.wait_for_timeout(2000)

    return signed_in, needs_login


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

            signed_in, needs_login = wait_signed_in(page, on_schedule)

            if not signed_in:
                try:
                    page.screenshot(path=str(DATA_DIR / "debug_last.png"), full_page=True)
                except Exception:
                    pass
                if needs_login:
                    log("Session expired: the portal is asking for a sign-in. Run login mode.")
                    return EXIT_NEEDS_LOGIN, b""
                log(f"Schedule did not load in time (url={page.url!r}).")
                return EXIT_NOT_LOADED, b""

            dl = page.locator('button[aria-label*="Download all runs" i], button:has-text("Download all runs")')
            end = time.time() + 75
            while time.time() < end and dl.count() == 0:
                page.wait_for_timeout(1500)
            if dl.count() == 0:
                page.screenshot(path=str(DATA_DIR / "debug_last.png"), full_page=True)
                log("No 'Download all runs' button (likely no runs today).")
                return EXIT_NO_RUNS, b""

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

            # The portal greys the button out when the day has no runs (weekends).
            end = time.time() + 20
            while time.time() < end and dl.first.is_disabled():
                page.wait_for_timeout(1000)
            if dl.first.is_disabled():
                log("'Download all runs' is disabled (no runs today).")
                return EXIT_NO_RUNS, b""

            with page.expect_download(timeout=60000) as d:
                dl.first.click(timeout=20000)
            path = DATA_DIR / "last_runs.csv"
            d.value.save_as(str(path))
            data = path.read_bytes()
            log(f"Downloaded {len(data)} bytes from EverDriven.")
        finally:
            ctx.close()
    return EXIT_OK, data


# ── datasets (the portal's GraphQL API) ──────────────────────────────────────
# The portal's pages read everything from one GraphQL endpoint with the
# signed-in session's bearer token. We open the drivers page once to get that
# token (and the provider id) and run a few read-only queries. Rider names,
# parents' contacts and home addresses are deliberately NOT requested: a
# stop's street address is asked for so schools can show theirs, and is
# dropped here, before it leaves the worker, for every stop that is a home.
_LOC = "name address1 city state zip"
_HOME_RE = re.compile(r"\bhome\b|sibling|grandma|grandpa|residence", re.I)


def _public_stops(items: list) -> list:
    """Keeps a stop's street address only when it is a named facility (a school)."""
    for it in items:
        for stop in ((it.get("payload") or {}).get("stops") or []):
            loc = stop.get("location") or {}
            name = (loc.get("name") or "").strip()
            if not name or _HOME_RE.search(name):
                loc.pop("address1", None)
                loc.pop("name", None)
    return items
QUERIES: dict[str, str] = {
    "drivers": """query($p: ID!) { drivers(mrmProvider: $p, bypassPagination: true) { totalItemCount results {
        keyValue payload { driverCode mDDCode firstName lastName picURL eligibleFlag eligibleDistricts deleteFlag
        vehicleInfo { make model color licensePlate } } } } }""",
    "routes": """query($p: ID!) { provider(mrmProvider: $p, providerId: $p) { acceptedOffers(bypassPagination: true) {
        totalItemCount results { ...Route } } } }""",
    "offers": """query($p: ID!) { provider(mrmProvider: $p, providerId: $p) { openOffers(bypassPagination: true) {
        totalItemCount results { ...Route } } } }""",
    "runs": """query($p: ID!, $s: DateTime!, $e: DateTime!) { provider(mrmProvider: $p, providerId: $p) {
        runsV2(startDate: $s, endDate: $e, bypassPagination: true) { totalItemCount results {
          keyValue passengers requirements equipment { name count }
          payload { vehicleRunID routeName runState miles dueDateTLT districts
            driverInfo { driverCode driverName vehicleLicense driverSubstituteFlag }
            stops { order dueTimeTLT pUTripGUIDs dOTripGUIDs location { %s } }
            trips { tripGUID tripNumber tripState serviceLevel requiresMonitor requirements equipment } } } } } }""" % _LOC,
}
ROUTE_FRAGMENT = """fragment Route on SubscriptionRun {
  keyValue requirements tripDays equipment { name count } offer { offerStatus offeredToProviderUTC }
  payload { routeName subscriptionRunId startDate endDate districts tripTypes pickupAMPM
    driverInfo { driverCode driverName } substituteDriverInfo { driverCode driverName }
    schedules { dayOfWeek tripType estimatedMiles estimatedPayAmount numberOfStops
      firstPickUp { dueTimeTLT location { name city personalLocation } }
      lastDropOff { dueTimeTLT location { name city personalLocation } } } } }"""


def fetch_data(names: list[str]) -> int:
    """Reads the requested datasets into last_data.json: {name: {items, total} | {error}}."""
    from playwright.sync_api import sync_playwright

    names = [n for n in names if n in QUERIES]
    cap: dict = {}
    out: dict = {}
    with sync_playwright() as p:
        ctx = launch(p, headless=True)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()

        def on_request(req):
            if "sp-api.everdriven.com" in req.url and req.headers.get("authorization") and "auth" not in cap:
                cap["auth"] = req.headers["authorization"]
            if "sp-api.everdriven.com" in req.url and req.post_data and "provider" not in cap:
                try:
                    v = (json.loads(req.post_data) or {}).get("variables") or {}
                    if v.get("mrmProvider"):
                        cap["provider"] = v["mrmProvider"]
                except Exception:
                    pass

        page.on("request", on_request)
        try:
            page.goto(DRIVERS_URL, wait_until="domcontentloaded", timeout=60000)
            signed_in, needs_login = wait_signed_in(page, lambda _p: "auth" in cap and "provider" in cap)
            if not signed_in:
                if needs_login:
                    log("Session expired: the portal is asking for a sign-in. Run login mode.")
                    return EXIT_NEEDS_LOGIN
                log(f"Drivers page did not load in time (url={page.url!r}).")
                return EXIT_NOT_LOADED
            today = dt.datetime.now(PT).date().isoformat()
            for name in names:
                query = QUERIES[name] + ("\n" + ROUTE_FRAGMENT if "...Route" in QUERIES[name] else "")
                variables = {"p": cap["provider"], "s": f"{today}T00:00:00", "e": f"{today}T23:59:59"}
                if name != "runs":
                    variables = {"p": cap["provider"]}
                try:
                    resp = page.request.post(GRAPHQL_URL, timeout=120000, data=json.dumps({"query": query, "variables": variables}),
                                             headers={"authorization": cap["auth"], "content-type": "application/json"})
                    body = resp.json()
                    if resp.status != 200 or body.get("errors"):
                        msg = "; ".join(e.get("message", "?") for e in body.get("errors") or []) or f"HTTP {resp.status}"
                        out[name] = {"error": f"The portal refused the query: {msg}"[:400]}
                        continue
                    node = body["data"]
                    node = node["drivers"] if name == "drivers" else node["provider"][
                        {"routes": "acceptedOffers", "offers": "openOffers", "runs": "runsV2"}[name]]
                    items = node.get("results") or []
                    if name == "runs":
                        items = _public_stops(items)
                    out[name] = {"items": items, "total": node.get("totalItemCount")}
                    log(f"Read {name}: {len(out[name]['items'])} of {node.get('totalItemCount')}.")
                except Exception as exc:  # noqa: BLE001
                    out[name] = {"error": f"Couldn't read {name}: {exc}"[:400]}
        finally:
            ctx.close()
    LAST_DATA.write_text(json.dumps(out))
    return EXIT_OK


# The portal's own run page query (getRunById), cut down to what the run view
# shows. Only ever asked for one run a person opened, never in bulk.
LOOKUP_QUERY = """query($p: ID!, $r: Int!) { provider(mrmProvider: $p, providerId: $p) { runV2(runId: $r) {
  payload { trips { tripGUID memberPII { firstName lastName } }
    stops { order pUTripGUIDs dOTripGUIDs location { address1 city state zip } } } } } }"""


def _lookup_view(node: dict) -> dict:
    """Stops in order with their address and who gets on/off; no ids are kept."""
    payload = ((node or {}).get("payload")) or {}
    names = {}
    for t in payload.get("trips") or []:
        pii = t.get("memberPII") or {}
        names[t.get("tripGUID")] = " ".join(x for x in [(pii.get("firstName") or "").strip(), (pii.get("lastName") or "").strip()] if x) or "Rider"
    stops = []
    for s in sorted(payload.get("stops") or [], key=lambda x: x.get("order") or 0):
        loc = s.get("location") or {}
        line = ", ".join(x for x in [(loc.get("address1") or "").strip(), (loc.get("city") or "").strip()] if x)
        tail = " ".join(x for x in [(loc.get("state") or "").strip(), (loc.get("zip") or "").strip()] if x)
        stops.append({
            "order": s.get("order") or 0,
            "address": ", ".join(x for x in [line, tail] if x),
            "pickUp": [names.get(g, "Rider") for g in s.get("pUTripGUIDs") or []],
            "dropOff": [names.get(g, "Rider") for g in s.get("dOTripGUIDs") or []],
        })
    return {"stops": stops, "passengers": sorted(set(names.values()))}


def fetch_lookups(run_ids: list[int]) -> int:
    """Reads each run in full into last_lookup.json: {runId: view | {error}}."""
    from playwright.sync_api import sync_playwright

    cap: dict = {}
    out: dict = {}
    with sync_playwright() as p:
        ctx = launch(p, headless=True)
        page = ctx.pages[0] if ctx.pages else ctx.new_page()

        def on_request(req):
            if "sp-api.everdriven.com" in req.url and req.headers.get("authorization") and "auth" not in cap:
                cap["auth"] = req.headers["authorization"]
            if "sp-api.everdriven.com" in req.url and req.post_data and "provider" not in cap:
                try:
                    v = (json.loads(req.post_data) or {}).get("variables") or {}
                    if v.get("mrmProvider"):
                        cap["provider"] = v["mrmProvider"]
                except Exception:
                    pass

        page.on("request", on_request)
        try:
            page.goto(DRIVERS_URL, wait_until="domcontentloaded", timeout=60000)
            signed_in, needs_login = wait_signed_in(page, lambda _p: "auth" in cap and "provider" in cap)
            if not signed_in:
                return EXIT_NEEDS_LOGIN if needs_login else EXIT_NOT_LOADED
            for run_id in run_ids:
                try:
                    resp = page.request.post(GRAPHQL_URL, timeout=60000,
                                             data=json.dumps({"query": LOOKUP_QUERY, "variables": {"p": cap["provider"], "r": run_id}}),
                                             headers={"authorization": cap["auth"], "content-type": "application/json"})
                    body = resp.json()
                    if resp.status != 200 or body.get("errors"):
                        msg = "; ".join(e.get("message", "?") for e in body.get("errors") or []) or f"HTTP {resp.status}"
                        out[str(run_id)] = {"error": f"The portal refused the lookup: {msg}"[:300]}
                        continue
                    node = ((body.get("data") or {}).get("provider") or {}).get("runV2")
                    out[str(run_id)] = _lookup_view(node) if node else {"error": "The portal doesn't have this run."}
                    log(f"Looked up run {run_id}.")  # never log what it holds
                except Exception as exc:  # noqa: BLE001
                    out[str(run_id)] = {"error": f"Couldn't look up the run: {exc}"[:300]}
        finally:
            ctx.close()
    LAST_LOOKUP.write_text(json.dumps(out))
    return EXIT_OK


def run_lookups(lookups: list[dict]) -> None:
    """Looks the runs up and hands each back to Martech; the file never outlives this call."""
    ids = sorted({int(x["runId"]) for x in lookups if str(x.get("runId", "")).isdigit()})
    try:
        LAST_LOOKUP.unlink(missing_ok=True)
        try:
            code = subprocess.run([sys.executable, __file__, "lookup", ",".join(map(str, ids))], timeout=180, check=False).returncode
        except subprocess.TimeoutExpired:
            code = EXIT_NOT_LOADED
        results = json.loads(LAST_LOOKUP.read_text()) if code == EXIT_OK and LAST_LOOKUP.exists() else {}
        failed = None if code == EXIT_OK else FAILURES.get(code, ("error", f"Lookup failed (exit {code})."))[1]
        for x in lookups:
            view = results.get(str(x.get("runId"))) or {"error": failed or "Nothing was read."}
            try:
                api("lookup", timeout=30, json={"id": x.get("id"), **view})
            except Exception as exc:
                log(f"Couldn't deliver lookup {x.get('id')}: {exc}")
    finally:
        LAST_LOOKUP.unlink(missing_ok=True)


def read_data(names: list[str]) -> int:
    max_run = int(os.environ.get("FETCH_MAX_SECONDS", "360"))
    try:
        return subprocess.run([sys.executable, __file__, "data", ",".join(names)], timeout=max_run, check=False).returncode
    except subprocess.TimeoutExpired:
        log(f"Data read exceeded {max_run}s and was killed.")
        return EXIT_NOT_LOADED


def run_data(names: list[str]) -> tuple[str, str | None]:
    """Reads the datasets and hands each to Martech. Returns the agent state to report next."""
    try:
        LAST_DATA.unlink()
    except FileNotFoundError:
        pass
    code = read_data(names)
    if code != EXIT_OK:
        state, error = FAILURES.get(code, ("error", f"Data read failed (exit {code})."))
        for name in names:
            try:
                api("data", json={"dataset": name, "error": error})
            except Exception:
                pass
        if code == EXIT_NEEDS_LOGIN:
            write_status(session="expired", last_result=state, last_attempt=dt.datetime.now(PT).isoformat())
        return state, (None if state == "ok" else error)
    results = json.loads(LAST_DATA.read_text()) if LAST_DATA.exists() else {}
    for name in names:
        payload = {"dataset": name, **(results.get(name) or {"error": "Nothing was read."})}
        try:
            resp = api("data", timeout=180, json=payload)
            log(f"Delivered {name}: HTTP {resp.status_code} {resp.text[:160]}")
        except Exception as exc:
            log(f"Couldn't deliver {name}: {exc}")
    return "ok", None


# ── talking to Martech ───────────────────────────────────────────────────────
def _config() -> tuple[str, str] | None:
    url = os.environ.get("MARTECH_URL", "").rstrip("/")
    token = os.environ.get("CONNECTOR_TOKEN", "").strip()
    if not url or not token:
        log("ERROR: MARTECH_URL and CONNECTOR_TOKEN are required.")
        return None
    return url, token


def api(path: str, timeout: int = 30, **kw):
    import requests

    url, token = _config()  # type: ignore[misc]
    return requests.post(f"{url}/api/connectors/everdriven/{path}",
                         headers={"Authorization": f"Bearer {token}"}, timeout=timeout, **kw)


# What each download outcome means to Martech: (agent state, message).
FAILURES = {
    EXIT_NEEDS_LOGIN: ("login_required", "The portal asked for a sign-in: the saved session expired."),
    EXIT_NOT_LOADED: ("error", "The portal's schedule page didn't load in time."),
    EXIT_NO_RUNS: ("ok", "The portal lists no runs for today."),
    EXIT_EMPTY: ("error", "The portal returned an empty file."),
}


def download() -> int:
    """Runs `fetch` in its own process so a stuck browser is killed, not the agent."""
    max_run = int(os.environ.get("FETCH_MAX_SECONDS", "360"))
    try:
        return subprocess.run([sys.executable, __file__, "fetch"], timeout=max_run, check=False).returncode
    except subprocess.TimeoutExpired:
        log(f"Download exceeded {max_run}s and was killed.")
        return EXIT_NOT_LOADED


def deliver(sync_id: str | None) -> tuple[str, str | None]:
    """Uploads last_runs.csv for the job. Returns the agent state to report next."""
    data = LAST_CSV.read_bytes() if LAST_CSV.exists() else b""
    try:
        resp = api("runs", timeout=300, data={"syncId": sync_id or ""},
                   files={"file": ("runs.csv", data, "text/csv")})
    except Exception as exc:  # network: Martech will time the job out
        log(f"Upload failed: {exc}")
        return "error", f"Upload to Martech failed: {exc}"
    if resp.status_code == 200:
        log(f"Delivered: {resp.json().get('result')}")
        return "ok", None
    log(f"Upload HTTP {resp.status_code}: {resp.text[:200]}")
    return "error", f"Martech answered HTTP {resp.status_code}"


def run_job(sync_id: str | None) -> tuple[str, str | None]:
    code = download()
    now = dt.datetime.now(PT).isoformat()
    if code == EXIT_OK:
        state, error = deliver(sync_id)
        if state == "ok":
            write_status(session="ok", last_success=now, last_result="ok", consecutive_failures=0)
        else:
            write_status(last_attempt=now, last_result="upload_failed")
        return state, error
    state, error = FAILURES.get(code, ("error", f"Download failed (exit {code})."))
    try:
        api("report", json={"syncId": sync_id, "state": state, "error": error})
    except Exception as exc:
        log(f"Couldn't report the failure: {exc}")
    write_status(last_attempt=now, last_result=state,
                 **({"session": "expired"} if code == EXIT_NEEDS_LOGIN else {}))
    return state, (None if state == "ok" else error)


def run_once() -> int:
    if not _config():
        return EXIT_CONFIG
    state, _ = run_job(None)
    return EXIT_OK if state == "ok" else EXIT_UPLOAD


def run_fetch() -> int:
    code, data = fetch_csv()
    if code == EXIT_OK and len(data) < 20:
        log("Downloaded file looks empty.")
        return EXIT_EMPTY
    return code


# ── agent ────────────────────────────────────────────────────────────────────
def run_agent() -> int:
    if not _config():
        return EXIT_CONFIG
    log(f"Agent v{VERSION} started; Martech decides when to download.")
    # No state until the first job: a restart must not report "ok" over an expired session.
    state, error = None, None
    pause = 20
    while True:
        try:
            resp = api("poll", timeout=20, json={"state": state, "error": error, "version": VERSION})
            if resp.status_code == 401:
                log("Martech rejected the token (replaced or revoked?). Retrying in 5 min.")
                time.sleep(300)
                continue
            body = resp.json()
            pause = int(body.get("pollSeconds") or 20)
            job = body.get("job")
            wanted = [d for d in (body.get("data") or []) if d in QUERIES]
            lookups = [x for x in (body.get("lookups") or []) if isinstance(x, dict)]
        except Exception as exc:
            log(f"Can't reach Martech: {exc}")
            time.sleep(60)
            continue
        if lookups:  # a person is waiting on these: before anything else
            log(f"Looking up {len(lookups)} run(s) someone opened.")
            run_lookups(lookups)
            continue
        if job:
            log(f"Job {job.get('id')} ({job.get('trigger')}): downloading.")
            state, error = run_job(job.get("id"))
            continue  # poll right away: reports the new state, maybe a queued refresh
        if wanted:
            log(f"Reading from the portal: {', '.join(wanted)}.")
            state, error = run_data(wanted)
            continue
        time.sleep(pause)


def main() -> int:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    mode = sys.argv[1].lower() if len(sys.argv) > 1 else "agent"
    if mode == "login":
        return run_login()
    if mode == "once":
        return run_once()
    if mode == "fetch":
        return run_fetch()
    if mode == "data":
        return fetch_data((sys.argv[2] if len(sys.argv) > 2 else "").split(","))
    if mode == "lookup":
        return fetch_lookups([int(x) for x in (sys.argv[2] if len(sys.argv) > 2 else "").split(",") if x.isdigit()])
    return run_agent()


if __name__ == "__main__":
    sys.exit(main())
