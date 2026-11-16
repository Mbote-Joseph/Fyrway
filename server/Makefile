# Fyrway server developer commands. Run from server/.
PY ?= .venv/bin/python
COMPOSE ?= docker compose
PORT ?= 8000
SEED_EMAIL ?= demo@example.com

# Some Homebrew Python builds link pyexpat against an older system libexpat; prefer brew's.
ifneq ($(wildcard /opt/homebrew/opt/expat/lib),)
export DYLD_LIBRARY_PATH := /opt/homebrew/opt/expat/lib
endif

.PHONY: venv db migrate dev worker test cov lint check seed seed-delete openapi backup restore verify-backup up down

venv: ## create .venv and install pinned dev dependencies
	python3.13 -m venv .venv
	.venv/bin/pip install -r requirements-dev.txt

db: ## start PostgreSQL 17 (host port FYRWAY_DB_PORT, default 54329)
	$(COMPOSE) up -d --wait db

migrate: db
	$(PY) manage.py migrate

dev: migrate ## db + migrate + runserver on 0.0.0.0:$(PORT)
	$(PY) manage.py runserver 0.0.0.0:$(PORT)

worker: migrate ## run the durable job worker locally
	$(PY) manage.py run_worker

test: db ## pytest against PostgreSQL
	$(PY) -m pytest

cov: db
	$(PY) -m pytest --cov --cov-report=term-missing:skip-covered

lint:
	.venv/bin/ruff check .

check: lint test ## lint + tests + migration/schema drift
	$(PY) manage.py makemigrations --check --dry-run
	DJANGO_SETTINGS_MODULE=fyrway.settings.dev $(PY) manage.py spectacular --validate --fail-on-warn --file /dev/null

seed: migrate ## synthetic demo user/workspace (SEED_EMAIL=...)
	$(PY) manage.py seed_demo --email $(SEED_EMAIL)

seed-delete:
	$(PY) manage.py seed_demo --delete

openapi: ## regenerate the committed OpenAPI 3 schema
	DJANGO_SETTINGS_MODULE=fyrway.settings.dev $(PY) manage.py spectacular --file openapi.yaml --validate --fail-on-warn

backup: ## pg_dump + media into ./backups
	scripts/backup.sh

restore: ## make restore BACKUP=backups/fyrway-... [TARGET_DB=...]
	scripts/restore.sh $(BACKUP) $(TARGET_DB)

verify-backup: db ## backup -> restore into scratch DB -> compare fingerprints
	PYTHON=$(PY) scripts/verify-backup.sh

up: ## full stack (db + web + worker) using .env
	$(COMPOSE) up -d --build

down:
	$(COMPOSE) down
