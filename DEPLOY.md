# Deploying Moneyline

Instructions for an agent (or a person) setting up Moneyline on a Linux server. Work
through the steps in order. Run each **Verify** check before going on, and stop to ask the
owner if one fails.

## What you're deploying

- One Docker container: FastAPI + Uvicorn on port 8000, built from `Dockerfile`.
- All data lives in one SQLite file, `/data/moneyline.db`, inside the Docker volume
  `moneyline-data`. That includes accounts (phone numbers, names, password hashes),
  lists, and uploaded pictures (stored as BLOBs). **That volume is the whole state of
  the app. Never delete it, and never run `docker compose down -v`.**
- Public access goes through a **Cloudflare Tunnel** (the `cloudflared` service under
  the `tunnel` compose profile). Nothing is exposed on the server's public interfaces.
  Cloudflare provides HTTPS.
- There is no build step outside Docker, no external database, and no secrets to
  generate: the session signing key is created on first start and stored in the database.

## Ask the owner first

Get these before you start. Don't guess them.

1. **SSH access** to the server, and whether you may use `sudo`.
2. **The public hostname**, e.g. `wishlist.example.com`. Its domain must be on Cloudflare.
3. **A Cloudflare Tunnel token.** The owner makes it in Cloudflare Zero Trust →
   Networks → Tunnels → Create a tunnel → Cloudflared, then copies the token from the
   install command (the long string after `--token`). It is a secret: don't print it in
   logs or commit it.
4. **How you'll get the code onto the server:** `git clone` from
   `git@github.com:samcjohns/moneyline.git` (private repo, so the server needs a deploy
   key or the owner's credentials), or copied from the owner's machine with `rsync`.

## 1. Prepare the server

Needs Docker Engine with the Compose v2 plugin (`docker compose`, not `docker-compose`).

```sh
docker --version
docker compose version
```

If they're missing, install Docker from the official repository for the server's distro
(https://docs.docker.com/engine/install/). Don't use the distro's old `docker.io` package
if it lacks the compose plugin. Add the deploy user to the `docker` group, or use `sudo`
for every `docker` command below.

The app needs very little: about 150 MB of RAM, any CPU, and disk for the image (~200 MB)
plus the database (grows mostly with uploaded pictures, at most 5 MB each).

**Verify:** `docker run --rm hello-world` succeeds.

## 2. Get the code

Use `/opt/moneyline`. **The folder must be named `moneyline`:** Compose takes the
project name from it, and that name is part of the volume name (`moneyline_moneyline-data`).
Renaming the folder later would make Compose start over with an empty volume.

```sh
sudo mkdir -p /opt/moneyline && sudo chown "$USER" /opt/moneyline
git clone git@github.com:samcjohns/moneyline.git /opt/moneyline
# or, from the owner's machine:
# rsync -av --exclude .git --exclude .env --exclude data ./ server:/opt/moneyline/
cd /opt/moneyline
```

**Verify:** `ls /opt/moneyline` shows `Dockerfile`, `compose.yml`, `app/`.

## 3. Configure `.env`

```sh
cd /opt/moneyline
cp .env.example .env
chmod 600 .env
```

Edit `.env` so it reads:

```sh
COOKIE_SECURE=1
TUNNEL_TOKEN=<token from the owner>
```

- `COOKIE_SECURE=1` is required: the site is served over HTTPS, and the login cookie
  must be marked Secure. (With it on, logging in over plain `http://localhost:8080`
  won't stick. That's expected; use the public HTTPS hostname.)
- `.env` is gitignored. Never commit it.

## 4. Ports

`compose.yml` publishes the app on `127.0.0.1:8080` only (loopback, not reachable from
outside). Leaving it is fine and makes the health checks below possible. The README says
to remove it; you can, but then use `docker compose exec` for checks instead.

**Never change it to `8080:8000` or `0.0.0.0:8080:8000`.** Uvicorn trusts
`X-Forwarded-For` from any source (`--forwarded-allow-ips=*`), so a publicly exposed port
would let anyone fake their IP and bypass the login rate limits. All public traffic must
come through the tunnel.

Also check the firewall doesn't need anything: the tunnel connects outward, so **no
inbound ports** need to be opened.

## 5. Build and start

```sh
cd /opt/moneyline
docker compose --profile tunnel up -d --build
```

Leave out `--profile tunnel` and the `cloudflared` container won't start.

**Verify:**

```sh
docker compose --profile tunnel ps          # app shows "healthy" after ~30 s; cloudflared "running"
curl -fsS http://127.0.0.1:8080/healthz     # succeeds
docker compose logs cloudflared | grep -i "registered tunnel connection"   # at least one line
```

## 6. Point the tunnel at the app

In Cloudflare Zero Trust → Networks → Tunnels → (the tunnel) → Public Hostname, add:

| Field | Value |
|---|---|
| Subdomain / Domain | the hostname from the owner |
| Type | `HTTP` |
| URL | `app:8000` |

`app` is the compose service name. `cloudflared` runs on the same compose network, so it
resolves it. Don't use `localhost:8080`: inside the `cloudflared` container, localhost is
the container itself.

If you don't have dashboard access, give the owner this table and wait for them.

**Verify:**

```sh
curl -fsS https://<hostname>/healthz
curl -sI https://<hostname>/ | head -1      # HTTP/2 200
```

Then, in a browser at `https://<hostname>`, sign up for a test account, add an item, log
out, log back in, and delete the account in Settings. If login doesn't stick, check that
`COOKIE_SECURE=1` is set and that you're on `https://`.

## 7. Back up the database

The database runs in WAL mode, so **don't copy `moneyline.db` while the app is running**:
the copy can miss recent writes or be corrupt. Use SQLite's backup API through the
container instead.

Create `/opt/moneyline/backup.sh`:

```sh
#!/bin/sh
set -eu
cd /opt/moneyline
mkdir -p backups
stamp=$(date -u +%Y%m%d-%H%M%S)
docker compose exec -T app python -c "import sqlite3; s=sqlite3.connect('/data/moneyline.db'); d=sqlite3.connect('/data/backup.db'); s.backup(d); d.close()"
docker compose cp app:/data/backup.db "backups/moneyline-$stamp.db"
docker compose exec -T app rm /data/backup.db
chmod 600 "backups/moneyline-$stamp.db"
# keep 30 days
find backups -name 'moneyline-*.db' -mtime +30 -delete
```

```sh
chmod 700 /opt/moneyline/backup.sh
/opt/moneyline/backup.sh && ls -l /opt/moneyline/backups
( crontab -l 2>/dev/null; echo "17 3 * * * /opt/moneyline/backup.sh >> /opt/moneyline/backups/backup.log 2>&1" ) | crontab -
```

Backups hold personal data (phone numbers, names). Keep them `chmod 600`, and ask the
owner whether they also want copies sent off the server. Don't set that up on your own.

**Verify:** the backup opens and has data:
`python3 -c "import sqlite3; print(sqlite3.connect('/opt/moneyline/backups/<file>').execute('select count(*) from users').fetchone())"`

### Restoring

```sh
cd /opt/moneyline
docker compose stop app
docker compose cp backups/<file>.db app:/data/moneyline.db
docker compose run --rm --no-deps --entrypoint rm app -f /data/moneyline.db-wal /data/moneyline.db-shm
docker compose --profile tunnel up -d
```

## Updating to a new version

```sh
cd /opt/moneyline
./backup.sh
git pull                                    # or rsync again, still excluding .env
docker compose --profile tunnel up -d --build
```

Schema migrations run by themselves on start (`db.migrate()`). Static files are baked into
the image, so `--build` is always needed. Then run the step 5 and 6 checks again.

## Operating it

| Task | Command (in `/opt/moneyline`) |
|---|---|
| Status | `docker compose --profile tunnel ps` |
| App logs | `docker compose logs -f app` |
| Tunnel logs | `docker compose logs -f cloudflared` |
| Restart | `docker compose --profile tunnel restart` |
| Stop (data kept) | `docker compose --profile tunnel down` |

Both containers have `restart: unless-stopped`, so they come back after a reboot once
Docker starts. Check that it does: `sudo systemctl is-enabled docker` → `enabled`.

## Don't

- Run `docker compose down -v`, `docker volume rm`, or `docker system prune --volumes`.
  They delete every account and list.
- Publish port 8000/8080 on a public interface (see step 4).
- Commit `.env` or paste the tunnel token anywhere.
- Run more than one `app` replica: rate limits live in memory, and SQLite is meant for
  one writer process.
- Set `OWNER_PASSWORD`. It's from an older version and ignored (it only logs a warning).

## Troubleshooting

| Symptom | Likely cause |
|---|---|
| `https://<hostname>` gives Cloudflare error 1033 | `cloudflared` isn't running or the token is wrong. Check its logs. |
| Cloudflare 502 / "Bad gateway" | The public hostname URL isn't `http://app:8000`, or the app container is down or unhealthy. |
| Login works but you're logged out right away | `COOKIE_SECURE` doesn't match: it must be `1` behind HTTPS. Restart after changing `.env` (`up -d`, not just `restart`, so env changes apply). |
| Everyone shares one rate limit / gets "Too many tries" | Traffic is reaching the app without going through the tunnel, or a proxy in between drops `X-Forwarded-For`. |
| `docker compose up` complains about `TUNNEL_TOKEN` | Don't edit `${TUNNEL_TOKEN:-}` in `compose.yml`; the `:-` default must stay. |
| Data gone after a redeploy | The project folder was renamed or moved, so Compose made a new volume. The old one is still there: `docker volume ls`, look for `*_moneyline-data`. |
