# moneyline

A ranked wishlist web app. Every new item has to fight for its spot: a binary search asks
"more or less than X?" until it knows exactly where the item goes. See [CONCEPT.md](CONCEPT.md).

## Run it locally

```sh
cp .env.example .env        # optional: set OWNER_PASSWORD
docker compose up --build   # http://localhost:8080
```

Data lives in SQLite at `/data/moneyline.db`, inside the `moneyline-data` Docker volume,
so it survives restarts and rebuilds. `docker compose down -v` wipes it.

## Production (Cloudflare Tunnel)

1. Create a tunnel in Cloudflare Zero Trust and point its public hostname at `http://app:8000`.
2. In `.env`, set `TUNNEL_TOKEN`, `OWNER_PASSWORD` and `COOKIE_SECURE=1`.
3. Remove the `ports:` mapping from `compose.yml` so nothing is published on the host.
4. `docker compose --profile tunnel up -d --build`

## Layout

- `app/main.py`: FastAPI JSON API, owner auth, share endpoint, static files
- `app/db.py`: SQLite schema and rank helpers (ranks are contiguous per list)
- `app/static/`: vanilla JS frontend, with no build step (`app.js` owner view, `share.js` public view)

Comparisons run in the browser. The server only receives the final position, so undo and
cancel never touch the database.
