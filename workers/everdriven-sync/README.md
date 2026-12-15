# EverDriven schedule connector

Downloads the "all runs" CSV from the EverDriven Service Provider portal when
Martech asks for it, and sends it back to Martech. Martech decides when: on the
client's schedule (set in **Dispatch → Portal connector**, e.g. every 10 min,
5 AM–7 PM Pacific) and whenever someone presses **Refresh from EverDriven**.
The worker polls Martech every ~20 s; that poll is also its heartbeat, so
Martech shows it offline when it stops.

It exists because EverDriven offers no provider API and its Microsoft (Azure AD
B2C) login rejects datacenter IPs, so the fetch must run on a residential or
office connection. It runs in Docker on **Xpert** (Vivo-controlled), not on
any employee's computer. If EverDriven ever provides an API, this worker is
replaced and nothing else in Martech changes.

## Run on the host

```sh
cp env.example .env && chmod 600 .env   # MARTECH_URL + CONNECTOR_TOKEN from Martech
docker compose build
MODE=once docker compose run --rm everdriven-sync     # one test download + upload
docker compose up -d                                   # the agent (restarts by itself)
docker logs -f everdriven-sync
cat data/status.json                                   # health
```

## First sign-in (and whenever the session expires)

The worker never stores or types the EverDriven password. A person signs in
once through a remote view of the browser:

```sh
# on the host
docker compose stop everdriven-sync
MODE=login docker compose run --rm --service-ports everdriven-sync
# on your Mac
ssh -N -L 6080:localhost:6080 xpert
# then open http://localhost:6080/vnc.html, sign in, tick "Stay signed in",
# wait for the schedule table. The session is saved automatically.
docker compose up -d
```

`data/` holds the browser profile (the live session): treat it like a password.

### Automatic sign-in

The portal's Microsoft sign-in has no "stay signed in", so the session ends
after about a day. With `EVERDRIVEN_EMAIL` and `EVERDRIVEN_PASSWORD` in `.env`
the agent signs in again by itself when that happens: at most one try an hour,
and after 3 rejected tries it stops (so the account is never locked) until a
person signs in once in login mode. If the portal ever asks for a verification
code, it gives up the same way. Martech's connector alerts say when a person
is needed. The password is never logged; `.env` stays `chmod 600`.

## What Martech sees

Each job ends as **done** (with the counts) or **failed** with the reason:
`login_required` (session expired → sign in again, see above), the schedule
page didn't load, no runs listed today, or the upload failed. The connector's
state and last contact show on the Portal connector tab; `data/status.json`
keeps the same locally.

Changing the token in Martech disconnects this worker until `.env` gets the
new one (`docker compose up -d` after editing).
