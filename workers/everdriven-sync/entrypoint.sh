#!/bin/sh
# MODE=agent (default): polls Martech and downloads when told to, headless.
# MODE=login: virtual display + noVNC on :6080 so a person can sign in once.
# MODE=once: a single fetch + upload (for testing).
set -e
MODE="${MODE:-agent}"

if [ "$MODE" = "login" ]; then
  Xvfb :99 -screen 0 1600x900x24 -nolisten tcp >/tmp/xvfb.log 2>&1 &
  export DISPLAY=:99
  sleep 1
  # VNC only on the container's loopback; noVNC is the single way in, and the
  # compose file publishes it on the host's 127.0.0.1 only (reach it via SSH tunnel).
  x11vnc -display :99 -localhost -nopw -forever -shared -quiet >/tmp/x11vnc.log 2>&1 &
  websockify --web /usr/share/novnc 6080 127.0.0.1:5900 >/tmp/novnc.log 2>&1 &
  exec python /app/sync.py login
fi

exec python /app/sync.py "$MODE"
