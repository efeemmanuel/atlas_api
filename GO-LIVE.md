# Going live

What has to be true before real businesses use Atlas, and what to do every day, month and new version. Tick it off from top to bottom.

## 1. The server

- [ ] Postgres 14 or newer, reachable **only** from the API, never from the internet, with the disk encrypted (a setting at the hosting company).
- [ ] The API connects to Postgres directly, not through a "pooler" address (PgBouncer): that can refuse the settings Atlas sends when it connects.
- [ ] The web app and the API over https. Only the web app is open to the world; it calls the API (`API_URL`).
- [ ] On the API server: `pg_dump` and `pg_restore` of the same version as Postgres or newer, and `gpg` (Debian/Ubuntu: `apt install postgresql-client gnupg`).
- [ ] The clock of the server is right (codes from an authenticator app depend on it).
- [ ] Both apps start again by themselves after a restart of the server.

## 2. The settings (`.env` of the API)

Atlas doesn't start live while one of the first group is wrong, and says which.

- [ ] `NODE_ENV=production`, `WEB_APP_URL=https://...`, `DB_SYNCHRONIZE=false`
- [ ] `DB_SSL=true` (or `private` when the database is on the same closed network), a strong `DB_PASSWORD`
- [ ] `JWT_ACCESS_SECRET`, `INTEGRATIONS_KEY`, `DELIVERY_CODE_KEY`: each its own `openssl rand -hex 32`
- [ ] `TRUST_PROXY`: the address of the web app. Without it everybody shares one request limit.
- [ ] `ZEPTOMAIL_TOKEN`, `MAIL_FROM_EMAIL`: **without email nobody can sign up, get a code or reset a password.** Send yourself one.
- [ ] `BACKUP_KEY` (its own `openssl rand -hex 32`) and `BACKUP_DIR`
- [ ] A copy of `INTEGRATIONS_KEY`, `DELIVERY_CODE_KEY` and `BACKUP_KEY` in a password manager two people can open. **Without `BACKUP_KEY` a backup can't be read by anybody, us included. Never keep it beside the backups.**

## 3. Backups

- [ ] Every night (`crontab -e`, in the folder of the API, after `npm run build`):
  ```
  15 2 * * * cd /srv/atlas_api && npm run -s backup >> /var/log/atlas-backup.log 2>&1
  ```
- [ ] The database user may make databases (`CREATEDB`), only needed for the test and for putting one back.
- [ ] The files in `BACKUP_DIR` are copied to **another place** (another company or region) by themselves, by the hosting company or a tool such as rclone. A backup on the same server is lost together with it.
- [ ] `npm run backup:test` once now, then every month. It puts the newest one in a database of its own, looks inside, and removes it again.

A backup is locked, read back before it counts, and kept `BACKUP_KEEP_DAYS` (30). When there is no good one for 26 hours, everybody of the Atlas team gets a notification and an email. At worst one day of work is lost; if that is too much, also turn on "point in time recovery" at the hosting company.

### Putting one back

1. Take the newest file: `ls $BACKUP_DIR`
2. `npm run backup:restore -- <file> atlas_back` makes a **new** database and never touches the one you have.
3. Look at the numbers it prints. Do they make sense?
4. Stop Atlas, set `DB_NAME=atlas_back`, start Atlas. Keep the old database until you are sure.

Never start Atlas on a restored copy just to look around: it sends messages to real people.

Without Atlas: `gpg --decrypt <file> | pg_restore --no-owner --dbname <new database>`; gpg asks for `BACKUP_KEY`.

## 4. The first hour

- [ ] `npm run platform:admin -- you@example.com "Your Name"`, then sign in at `/platform/login`.
- [ ] Two people of the team have an account.
- [ ] `/api/v1/health` is watched by something that calls you when it doesn't answer.
- [ ] The terms and the words people agree to (Atlas team, Consent) are read by a lawyer.
- [ ] Go through one delivery yourself on a real phone: sign up, client, rider, delivery, the rider's link, the code, the cash, close the day. Once with the network off.

## 5. Every new version

1. `npm run backup`. Look which steps for the tables are new (`src/infrastructure/database/migrations`).
2. Put the new API there and start it: it changes the tables by itself, or doesn't start and changes nothing.
3. Then the web app.
4. Going back after the tables changed means putting the backup of step 1 back: work done since is lost. So look for ten minutes before you walk away.

## 6. When it gets slow

The log has a line for every question to the database over `SLOW_QUERY_MS` (500), with the page that asked: `Slow: 1240 ms, GET /api/v1/shipments. SELECT ...`. It never holds names, phones or codes. Many of the same line: that page needs work.
