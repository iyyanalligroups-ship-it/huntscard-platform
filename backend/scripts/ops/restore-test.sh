#!/usr/bin/env bash
# Proves the nightly backup (/usr/local/sbin/mongo-backup.sh) can really be restored.
#
# Safe by design: it starts a TEMPORARY private mongod (127.0.0.1:$TEST_PORT, its own empty data folder, no password),
# restores ONLY the huntscard archive into it, compares the collection counts with the live database (read-only),
# then stops that mongod and deletes its folder. The real MongoDB, the live data and the other businesses' databases are never written to.
#
#   sudo bash restore-test.sh                  # newest local copy: /var/backups/mongo/<date>/huntscard.archive.gz
#   sudo FROM_DRIVE=1 bash restore-test.sh     # download the newest copy from Google Drive (gdrive-crypt:) first
#   sudo bash restore-test.sh /path/huntscard.archive.gz
# Needs: mongod + mongorestore (mongodb-database-tools), node, and rclone for FROM_DRIVE=1. Run as root (backups are root-only).
set -euo pipefail
umask 077

SERVER_DIR="${SERVER_DIR:-/var/www/huntscard-platform/backend}"
ENV_FILE="${ENV_FILE:-$SERVER_DIR/.env}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/mongo}"
REMOTE="${REMOTE:-gdrive-crypt:}"
APP="${APP:-huntscard}"
TEST_PORT="${TEST_PORT:-27999}"

log() { echo "$(date -u +%FT%TZ) [restore-test] $*"; }

command -v mongod >/dev/null || { log "mongod not found"; exit 1; }
command -v mongorestore >/dev/null || { log "mongorestore not found (apt install mongodb-database-tools)"; exit 1; }
command -v node >/dev/null || { log "node not found"; exit 1; }
if ss -ltn 2>/dev/null | grep -q ":${TEST_PORT} "; then log "port $TEST_PORT is already in use, set TEST_PORT to another"; exit 1; fi

DL_DIR=""; WORK=""; PIDFILE=""
cleanup() {
  if [ -n "$PIDFILE" ] && [ -s "$PIDFILE" ]; then
    kill "$(cat "$PIDFILE")" 2>/dev/null || true
    for _ in $(seq 1 30); do kill -0 "$(cat "$PIDFILE")" 2>/dev/null || break; sleep 1; done
  fi
  [ -n "$WORK" ] && rm -rf "$WORK"
  [ -n "$DL_DIR" ] && rm -rf "$DL_DIR"
  return 0
}
trap cleanup EXIT

if [ -n "${1:-}" ]; then
  ARCHIVE="$1"
elif [ "${FROM_DRIVE:-0}" = "1" ]; then
  command -v rclone >/dev/null || { log "rclone not found"; exit 1; }
  NEWEST="$(rclone lsf "$REMOTE" --dirs-only | sed 's#/$##' | sort | tail -1)"
  [ -n "$NEWEST" ] || { log "no backup folders found in $REMOTE"; exit 1; }
  DL_DIR="$(mktemp -d)"
  log "downloading $REMOTE$NEWEST/$APP.archive.gz from Google Drive"
  rclone copy "$REMOTE$NEWEST/$APP.archive.gz" "$DL_DIR" --quiet
  ARCHIVE="$DL_DIR/$APP.archive.gz"
else
  NEWEST="$(ls -1 "$BACKUP_DIR" 2>/dev/null | sort | tail -1 || true)"
  [ -n "$NEWEST" ] || { log "no local backups in $BACKUP_DIR"; exit 1; }
  ARCHIVE="$BACKUP_DIR/$NEWEST/$APP.archive.gz"
fi
[ -s "$ARCHIVE" ] || { log "archive missing or empty: $ARCHIVE"; exit 1; }

URI="$(grep -m1 -E '^(MONGO_URI|MONGODB_URI)=' "$ENV_FILE" | cut -d= -f2- | tr -d '\r' | sed -E "s/^['\"]//; s/['\"]\$//")"
[ -n "$URI" ] || { log "MONGO_URI not found in $ENV_FILE"; exit 1; }
LIVE_DB="$(printf '%s' "$URI" | sed -e 's/?.*$//' -e 's#.*/##')"
[ -n "$LIVE_DB" ] || { log "could not read the database name from MONGO_URI"; exit 1; }

log "archive: $ARCHIVE ($(stat -c %s "$ARCHIVE") bytes)"

# 1. temporary private mongod
WORK="$(mktemp -d)"
PIDFILE="$WORK/mongod.pid"
mkdir -p "$WORK/data"
log "starting a temporary mongod on 127.0.0.1:$TEST_PORT (separate from the real MongoDB)"
mongod --dbpath "$WORK/data" --port "$TEST_PORT" --bind_ip 127.0.0.1 --wiredTigerCacheSizeGB 0.25 \
  --fork --logpath "$WORK/mongod.log" --pidfilepath "$PIDFILE" >/dev/null \
  || { log "could not start the temporary mongod"; tail -5 "$WORK/mongod.log" 2>/dev/null || true; exit 1; }

# 2. restore into it
TEST_URI="mongodb://127.0.0.1:$TEST_PORT"
RESTORE_LOG="$WORK/restore.log"
log "restoring ${LIVE_DB}.* into the temporary mongod"
if ! mongorestore --uri="$TEST_URI" --archive="$ARCHIVE" --gzip --nsInclude="${LIVE_DB}.*" >"$RESTORE_LOG" 2>&1; then
  log "FAILED: mongorestore error (last lines below)"
  tail -15 "$RESTORE_LOG"
  exit 1
fi
tail -2 "$RESTORE_LOG"

# 3. compare with live (read-only counts)
log "comparing counts"
set +e
( cd "$SERVER_DIR" && MONGO_URI="$URI" TEST_URI="$TEST_URI" LIVE_DB="$LIVE_DB" ENV_FILE="$ENV_FILE" node scripts/ops/restore-compare.js )
RC=$?
set -e

if [ "$RC" -eq 0 ]; then log "PASSED"; else log "FAILED (exit $RC)"; fi
exit "$RC"
