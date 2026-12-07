# HuntsTAG (Huntscard) backend: incident and rollback guide

Server: Hostinger VPS (Ubuntu 24.04), nginx, pm2 (root). App: **`huntscard-api`** (port 4100, code in `/var/www/huntscard-platform/backend`).
`huntscard-test-api` is a separate test copy: do not touch it during an incident on the live app.
Other businesses share this VPS. **Never** run `pm2 restart all`, `pm2 stop all` or `pm2 delete`. Always name the app.
Code on the VPS is only pulled from GitHub (`sudo git pull`). Never edit code on the VPS.

## 1. First 2 minutes: what is wrong?

```
curl -si http://127.0.0.1:4100/health                # expect 200 {"ok":true,"status":"ok","db":"up"}
sudo pm2 status huntscard-api                        # online? restarts (↺) climbing?
sudo pm2 logs huntscard-api --err --lines 50 --nostream
sudo pm2 logs huntscard-api --lines 100 --nostream | grep -E '"status":5'
```

| You see | Meaning | Go to |
|---|---|---|
| health returns `503` / `"db":"down"` | MongoDB is unreachable | 3 |
| health returns `503` / `"status":"shutting_down"` | the app is stopping (a restart is running) | wait 15 s, check again |
| pm2 status `errored` or restarts rising | app crashes at start | 2 (rollback) |
| health ok but the site gives 502 from outside | nginx upstream marked down | 4 |
| many `5xx` lines after a deploy | bad release | 2 (rollback) |
| slow; runtime lines show high `loopP99Ms` / `rssMB` | overload or memory leak | 5 |
| photos / videos / 3D models are missing | uploads folder problem | 7 |
| data is wrong or deleted | data incident | 6 |

Also look at Sentry (errors only) for the first error after the incident started. The request id in a log line (`"id":"..."`) is the same id Sentry shows.

## 2. Roll back a bad release (code)

Find the last good commit, then go back to it. This does not change the database.

```
cd /var/www/huntscard-platform
sudo git log --oneline -10                      # pick the last commit that worked
sudo git checkout <good-commit>                 # detached head is fine for an emergency
cd backend && sudo npm ci --omit=dev            # restores the matching packages
sudo pm2 restart huntscard-api --update-env
curl -si http://127.0.0.1:4100/health
```

Later, when the fix is on GitHub: `cd /var/www/huntscard-platform && sudo git checkout main && sudo git pull origin main`, then `cd backend && sudo npm ci --omit=dev` and restart again.

Package-only problem (after a dependency update): `sudo git checkout <old-commit> -- backend/package-lock.json`, then `sudo npm ci --omit=dev` and restart.

Note: a newer release may have added database indexes (see `scripts/index-report.js`). They stay after a rollback. That is harmless.

## 3. MongoDB is down

```
sudo systemctl status mongod --no-pager | head -15
sudo journalctl -u mongod --no-pager -n 50
df -h /                                          # a full disk is the most common reason
sudo systemctl restart mongod                    # only mongod; other businesses use it too
```
The app reconnects by itself. Check `/health` again after about 30 seconds. If it does not recover, `sudo pm2 restart huntscard-api`.

## 4. Site gives 502 but the app is healthy

nginx can mark the app "down" after a restart ("no live upstreams").
```
sudo tail -n 30 /var/log/nginx/error.log
sudo nginx -t && sudo systemctl reload nginx     # reload, not restart
```

## 5. Overload or memory problems

One JSON line a minute is written to the log:
```
sudo pm2 logs huntscard-api --lines 200 --nostream | grep '"type":"runtime"' | tail -5
free -m; uptime
```
`loopP99Ms` above 200 = something blocks the server. `heapUsedMB` that only climbs for days = a memory leak.
Restart only the app (`sudo pm2 restart huntscard-api`) and tell the developer with the runtime lines.

Abuse on login / OTP: the rate limits answer 429. Do not switch them off; check `sudo pm2 logs huntscard-api | grep -c " 429"` and the access log for the IP.

## 6. Data incident (deleted or corrupted data)

1. **Stop the damage first**: find the cause (a bad deploy, a script) and roll back (section 2).
2. **Do not write to the live database while you are unsure.**
3. Restore into a SEPARATE place and look at it (section 8). Copy only the needed documents back, with the owner's approval.
4. Write down: when it started, what was affected, which backup file was used.

## 7. Backups: what is covered and what is NOT

**Database: covered.** `/etc/cron.d/mongo-backup` runs `/usr/local/sbin/mongo-backup.sh` every day at 21:00 server time.
It dumps each app database to its own file (`huntscard.archive.gz` is only Huntscard), keeps 3 days on the VPS in
`/var/backups/mongo/<date>/`, uploads to the **encrypted** Google Drive remote `gdrive-crypt:` (7 days kept) and pings healthchecks.io.
Check it: `sudo tail -10 /var/log/mongo-backup.log` (expect `dump ok: huntscard`, `upload ok`, `heartbeat ok`).

**Files: NOT covered.** Photos, videos, 3D models, card designs and banners are saved on the VPS disk, in
`/var/www/huntscard-platform/backend/uploads/` (folders such as `contact-photos`, `designs`, `magic-art`, `magic-cards`,
`photos`, `plan-variants`, `street-art`). The nightly job saves only the database. If the VPS disk is lost, the database
can be restored but **the files are gone** and the database would point to files that no longer exist.
Also on disk only: `backend/activity-backups/` (local copy of activity logs; the Drive copy is separate) and `backend/public-tap/`.

Important when you add a backup for the files: the nightly script runs `rclone delete gdrive-crypt: --min-age 7d`. That cleans the
**whole** remote, so anything copied under `gdrive-crypt:` older than 7 days would be deleted by it. Use a different remote or
a different cleanup rule for the files. Do not copy uploads into `gdrive-crypt:` as it is.

Size check: `sudo du -sh /var/www/huntscard-platform/backend/uploads/*  | sort -h`

## 8. Restore test (database)

Do it once now, then once a month. It starts a TEMPORARY private mongod on 127.0.0.1:27999 (its own empty folder, nothing to do with the real MongoDB),
restores the newest Huntscard archive into it, compares collection counts with the live database (read-only), then stops that
mongod and deletes it. The real MongoDB and the other businesses are not touched.
One-time: `sudo apt-get install -y mongodb-database-tools` if `mongorestore` is missing.
```
sudo bash /var/www/huntscard-platform/backend/scripts/ops/restore-test.sh                 # newest copy on the VPS
sudo FROM_DRIVE=1 bash /var/www/huntscard-platform/backend/scripts/ops/restore-test.sh    # newest copy from Google Drive (proves the offsite copy works)
```
Expected last lines: `RESULT: restore looks good` and `PASSED`.

A backup that was never restored is not a backup. If the test fails, fix that before anything else.
The encrypted remote needs the rclone password config. Keep a copy of `rclone config` (and its password) somewhere safe OFF the VPS,
otherwise the Drive backups cannot be read if the VPS is lost.

## 9. Real restore into the live database (last resort)

Only with the owner's approval, after you checked the data in a test restore.
Stop writes first (`sudo pm2 stop huntscard-api`), take a fresh dump of the current state, then restore the chosen archive with
`mongorestore --nsInclude="<dbname>.*"`. Do not use `--drop` on the live database unless you mean to replace every collection.
Start the app again (`sudo pm2 start huntscard-api`) and check `/health`.

## 10. After any incident

- Write 5 lines: time, symptom, cause, fix, what to change so it does not happen again.
- Check Sentry for new issues, and `pm2 logs` for new 5xx for 30 minutes.
