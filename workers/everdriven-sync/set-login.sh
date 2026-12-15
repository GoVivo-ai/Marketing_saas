#!/usr/bin/env bash
# Saves the EverDriven account for automatic sign-in into .env (chmod 600)
# and restarts the agent. Run it on the host, in your own terminal:
#   ssh -t xpert ~/proyectos/everdriven-sync/set-login.sh
# The password is read without echo and never printed.
set -euo pipefail
cd "$(dirname "$0")"
[ -f .env ] || { echo ".env not found here." >&2; exit 1; }

read -r -p "EverDriven email: " email
read -r -s -p "EverDriven password: " pass; echo
[ -n "$email" ] && [ -n "$pass" ] || { echo "Nothing saved (empty)." >&2; exit 1; }
case "$email$pass" in *\'*) echo "Single quotes aren't supported here; edit .env by hand." >&2; exit 1;; esac

umask 077
tmp=$(mktemp .env.XXXXXX)
grep -v -E '^(EVERDRIVEN_EMAIL|EVERDRIVEN_PASSWORD)=' .env > "$tmp" || true
# Single quotes: docker compose takes the value literally (a "$" stays a "$").
printf "EVERDRIVEN_EMAIL='%s'\nEVERDRIVEN_PASSWORD='%s'\n" "$email" "$pass" >> "$tmp"
chmod 600 "$tmp" && mv "$tmp" .env
unset pass

docker compose up -d --force-recreate everdriven-sync >/dev/null
echo "Saved. The agent restarted and will sign in by itself when the session ends."
