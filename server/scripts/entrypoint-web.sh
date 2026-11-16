#!/bin/sh
# Web container entrypoint: apply migrations (also creates the throttle cache table), then serve.
set -eu
python manage.py migrate --noinput
exec gunicorn fyrway.wsgi:application \
  --bind 0.0.0.0:8000 \
  --workers "${GUNICORN_WORKERS:-3}" \
  --threads "${GUNICORN_THREADS:-2}" \
  --timeout "${GUNICORN_TIMEOUT:-60}" \
  --max-requests 2000 --max-requests-jitter 200 \
  --forwarded-allow-ips "${FORWARDED_ALLOW_IPS:-127.0.0.1}" \
  --access-logfile - \
  --access-logformat '%(h)s "%(m)s %(U)s %(H)s" %(s)s %(b)s %(L)ss'
