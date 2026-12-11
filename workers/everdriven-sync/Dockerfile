FROM python:3.12-slim-bookworm

ENV PYTHONUNBUFFERED=1 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright \
    TZ=America/Los_Angeles

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt \
 && playwright install --with-deps chromium \
 && apt-get update \
 && apt-get install -y --no-install-recommends xvfb x11vnc novnc websockify tzdata \
 && rm -rf /var/lib/apt/lists/*

COPY sync.py entrypoint.sh /app/
RUN chmod +x /app/entrypoint.sh

VOLUME ["/data"]
ENTRYPOINT ["/app/entrypoint.sh"]
