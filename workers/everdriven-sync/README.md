# EverDriven schedule connector

Fetches the "all runs" CSV from the EverDriven Service Provider portal every
10 minutes (5 AM–7 PM Pacific) and posts it to Martech's `/upload-schedule`.
Martech keeps the history and runs everything downstream.

It exists because EverDriven offers no provider API and its Microsoft (Azure AD
B2C) login rejects datacenter IPs, so the fetch must run on a residential or
office connection. It runs in Docker on **Xpert** (Vivo-controlled), not on
any employee's computer. If EverDriven ever provides an API, this worker is
replaced and nothing else in Martech changes.

## Run on the host

```sh
cp env.example .env && chmod 600 .env   # fill UPLOAD_PASSWORD
docker compose build
MODE=once docker compose run --rm everdriven-sync     # one test fetch
docker compose up -d                                   # scheduled loop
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

## Exit codes / status.json `last_result`

`ok` · `needs_login` (session expired → sign in again) · `no_data` (no runs or
page didn't load) · `upload_failed` · `timeout`.
