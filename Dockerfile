FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    MODE=hub BIND=127.0.0.1 PORT=7070 HOSTFS=/hostfs

WORKDIR /app
COPY app/requirements.txt .
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev \
 && pip install --no-cache-dir -r requirements.txt \
 && apt-get purge -y gcc libc6-dev && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
COPY app/ .

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s CMD python /app/healthcheck.py

CMD ["sh", "/app/start.sh"]
