#!/bin/zsh
# Keep Fyrway installed and opening on the iPhone when it is signed with a free Apple account
# (those signatures expire after 7 days). Run by launchd every hour (see
# ios-keep-installed.plist); it does nothing until the signature runs out (Apple only issues a
# new free one then), then: backs up the phone's app data, makes Xcode issue a fresh 7-day profile, rebuilds,
# and installs over the existing app (never uninstalls, so the phone's data stays).
#
#   scripts/ios-keep-installed.sh           # renew only if needed
#   scripts/ios-keep-installed.sh --force   # renew now
#
# Needs: this Mac logged in and awake around the expiry time, and the
# iPhone reachable (same Wi-Fi or cable, paired with this Mac).
set -u
setopt null_glob

DEVICE_ID="${FYRWAY_IPHONE_ID:-3FB84117-2E88-5187-8937-BCEA3165FECF}"
TEAM_ID="${FYRWAY_TEAM_ID:-RPVSVSRSQK}"
BUNDLE_ID="app.fyrway.mobile"
CLIENT_DIR="${0:A:h:h}"
STATE_DIR="$HOME/Library/Application Support/FyrwayIosKeeper"
BUILD_DIR="$HOME/Library/Caches/FyrwayIosKeeper/DerivedData"
BACKUP_ROOT="$STATE_DIR/phone-backups"
STAMP="$STATE_DIR/installed-profile-expiry"
LOG="$STATE_DIR/keeper.log"
PROFILES_DIR="$HOME/Library/Developer/Xcode/UserData/Provisioning Profiles"
# Node 22 LTS (the Angular CLI refuses newer odd releases such as 25).
NODE_BIN="${FYRWAY_NODE_BIN:-$(print -l "$HOME"/.nvm/versions/node/v22.*/bin(nOn) | head -1)}"
export PATH="${NODE_BIN:+$NODE_BIN:}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:$PATH"

mkdir -p "$STATE_DIR" "$BACKUP_ROOT"
log() { print -r -- "$(date '+%Y-%m-%d %H:%M:%S') $*" >> "$LOG"; }
notify() { osascript -e "display notification \"$1\" with title \"Fyrway iPhone app\"" >/dev/null 2>&1; }
fail() { log "FAILED: $1"; notify "$1"; exit 1; }

expiry_of() { # profile file -> epoch seconds of ExpirationDate
  local d
  d=$(security cms -D -i "$1" 2>/dev/null | plutil -extract ExpirationDate raw - 2>/dev/null) || return 1
  date -j -u -f '%Y-%m-%dT%H:%M:%SZ' "$d" +%s 2>/dev/null
}
profiles_for_app() {
  local f
  for f in "$PROFILES_DIR"/*.mobileprovision; do
    security cms -D -i "$f" 2>/dev/null | plutil -extract Entitlements.application-identifier raw - 2>/dev/null \
      | grep -qx "$TEAM_ID.$BUNDLE_ID" && print -r -- "$f"
  done
}

now=$(date +%s)
force=0; [[ "${1:-}" == "--force" ]] && force=1
installed_until=$(cat "$STAMP" 2>/dev/null || echo 0)
left_h=$(( (installed_until - now) / 3600 ))
# Apple issues a new free signature only once the old one has run out, so renewing
# earlier just returns the same expiry. Renew from 10 minutes before expiry onwards.
if (( !force && installed_until - now > 600 )); then
  # One reminder the day before, in case the phone or this Mac will be away.
  if (( installed_until - now < 86400 )) && [[ ! -e "$STATE_DIR/warned-$installed_until" ]]; then
    : > "$STATE_DIR/warned-$installed_until"
    notify "The iPhone app renews itself tomorrow around $(date -r "$installed_until" '+%H:%M'). Keep this Mac on and the iPhone on the same Wi-Fi."
  fi
  log "ok: installed app valid for ${left_h} more hours"
  exit 0
fi

# Phone reachable?
if ! xcrun devicectl list devices 2>/dev/null | grep -F "$DEVICE_ID" | grep -q "available"; then
  log "iPhone not reachable (${left_h} hours left)"
  if [[ ! -e "$STATE_DIR/unreachable-$installed_until" ]]; then
    : > "$STATE_DIR/unreachable-$installed_until"
    notify "Fyrway on the iPhone needs renewing. Unlock the iPhone on the same Wi-Fi as this Mac; it will retry every hour."
  fi
  exit 0
fi
log "renewing (${left_h} hours left, force=$force)"

# 1. Back up the phone's app data (keep the last 5 backups).
# Folder by folder: iOS locks the app's screen snapshots (SplashBoard) while it is open, which
# aborts a copy of the whole Library. The database must copy; the others are best effort.
bk="$BACKUP_ROOT/$(date +%Y%m%d-%H%M%S)"
copy_dir() { # $1 = folder under Library
  local i
  for i in 1 2 3 4 5; do
    rm -rf "$bk/$1"; mkdir -p "$bk/$1"
    xcrun devicectl device copy from --device "$DEVICE_ID" --domain-type appDataContainer \
      --domain-identifier "$BUNDLE_ID" --source "Library/$1" --destination "$bk/$1" >/dev/null 2>&1 && return 0
    sleep 15
  done
  return 1
}
copy_dir CapacitorDatabase && [[ -n "$(print -l "$bk"/CapacitorDatabase/**/*(.L+0))" ]] \
  || fail "Could not back up the iPhone app data, so it was not renewed. It will try again in an hour."
for d in kvstore WebKit Preferences Cookies; do copy_dir "$d" || log "note: could not copy Library/$d (not needed for the database)"; done
print -l "$BACKUP_ROOT"/*(/On) | tail -n +6 | while read -r old; do rm -rf "$old"; done

# 2. Remove this app's cached (expiring) profile so Xcode fetches a fresh one.
for f in $(profiles_for_app); do rm -f "$f"; done

# 3. Build the web app and the signed iOS app.
cd "$CLIENT_DIR" || fail "Project folder not found: $CLIENT_DIR"
CI=1 NG_CLI_ANALYTICS=false npx ng build --configuration production < /dev/null >> "$LOG" 2>&1 || fail "Web build failed (see $LOG)."
npx cap sync ios < /dev/null >> "$LOG" 2>&1 || fail "Capacitor sync failed (see $LOG)."
ruby scripts/ios-configure.rb >> "$LOG" 2>&1 || fail "iOS project configure failed (see $LOG)."
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath "$BUILD_DIR" DEVELOPMENT_TEAM="$TEAM_ID" -allowProvisioningUpdates build >> "$LOG" 2>&1 \
  || fail "The iOS build failed. Open Xcode once and check you are signed in (Settings → Accounts)."
app="$BUILD_DIR/Build/Products/Release-iphoneos/App.app"
new_exp=$(expiry_of "$app/embedded.mobileprovision") || fail "Built app has no signing profile."
if (( new_exp <= installed_until + 60 && !force )); then
  log "Apple returned the same signature (until $(date -r "$new_exp" '+%Y-%m-%d %H:%M')); retrying in an hour"
  exit 0
fi
(( new_exp > now + 86400 )) || fail "Xcode did not issue a fresh signature. Open Xcode once (Settings → Accounts) and try again."

# 4. Install over the existing app (keeps its data).
ok=0
for i in 1 2 3 4 5 6; do
  xcrun devicectl device install app --device "$DEVICE_ID" "$app" >> "$LOG" 2>&1 && { ok=1; break; }
  sleep 15
done
(( ok )) || fail "Could not install on the iPhone. It will try again later."
print -r -- "$new_exp" > "$STAMP"
log "renewed: valid until $(date -r "$new_exp" '+%Y-%m-%d %H:%M')"
notify "Renewed. The app now opens until $(date -r "$new_exp" '+%a %d %b')."
