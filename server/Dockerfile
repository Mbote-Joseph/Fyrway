# Fyrway server image: python 3.13 slim, non-root, gunicorn.
FROM python:3.13-slim AS base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    DJANGO_SETTINGS_MODULE=fyrway.settings.prod \
    MEDIA_ROOT=/app/media

WORKDIR /app

# postgresql-client gives pg_dump/pg_restore for scripts/backup.sh inside the container.
RUN apt-get update \
    && apt-get install -y --no-install-recommends postgresql-client \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 10001 fyrway \
    && useradd --system --uid 10001 --gid fyrway --home-dir /app --shell /usr/sbin/nologin fyrway

COPY requirements.txt .
RUN pip install -r requirements.txt

COPY --chown=fyrway:fyrway . .

# collectstatic needs a syntactically valid prod config but no real secrets.
RUN DJANGO_SECRET_KEY=build-only-not-a-secret-000000000000000000000000000000000 \
    DJANGO_ALLOWED_HOSTS=build.invalid \
    python manage.py collectstatic --noinput -v0 \
    && mkdir -p /app/media && chown -R fyrway:fyrway /app/media /app/staticfiles \
    && chmod +x /app/scripts/*.sh

USER fyrway
EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/healthz').status==200 else 1)"

CMD ["/app/scripts/entrypoint-web.sh"]
