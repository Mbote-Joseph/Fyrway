# Fyrway developer commands. See docs/development.md.
.PHONY: bootstrap client server worker desktop test test-client test-server test-desktop e2e lint build android ios mac release-local

bootstrap:          ## Install all dependencies, start Postgres, migrate
	./scripts/bootstrap.sh

client:             ## Angular dev server (browser preview, sql.js SQLite)
	cd client && npx ng serve

server:             ## Django API (dev settings)
	cd server && .venv/bin/python manage.py runserver 0.0.0.0:8000

worker:             ## Durable background job worker
	cd server && .venv/bin/python manage.py run_worker

desktop:            ## Build client and launch Electron
	cd client && npx ng build
	cd desktop && npm run start

lint:
	cd client && npm run lint
	cd server && .venv/bin/ruff check .

test: test-client test-server test-desktop  ## Unit + integration tests

test-client:
	cd client && npx vitest run && npx ng build --configuration development

test-server:
	cd server && make test

test-desktop:
	cd desktop && npm test

e2e:                ## Playwright UI end-to-end tests (desktop + iPhone 14 Pro Max viewport)
	cd client && npx playwright test

build:              ## Production web build used by all shells
	cd client && npx ng build

android:            ## Signed universal release APK -> release-artifacts/Fyrway-Android.apk
	./scripts/build-android.sh

ios:                ## iOS simulator build (device/TestFlight builds need Apple distribution credentials)
	./scripts/build-ios.sh

mac:                ## Apple Silicon DMG -> release-artifacts/Fyrway-macOS-arm64.dmg
	./scripts/build-mac.sh

release-local: build android mac  ## Build all local artifacts and SHA256SUMS.txt
	cd release-artifacts && shasum -a 256 Fyrway-Android.apk Fyrway-macOS-arm64.dmg > SHA256SUMS.txt && cat SHA256SUMS.txt
