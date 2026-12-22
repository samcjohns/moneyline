# moneyline

A ranked wishlist web app. Every new item has to fight for its spot: a binary search asks
"do you want this more or less than X?" until it knows exactly where the item goes. You end
up with a strictly ordered list you can check against a budget and share with gift-givers.

See [CONCEPT.md](CONCEPT.md) for the product idea and [HANDOFF.md](HANDOFF.md) for how the
code works, decisions made so far, and what's left.

## Features

- **Ranking by comparison:** add an item, answer at most ⌈log₂(n+1)⌉ "more or less?"
  questions, and it lands in the right spot. Undo, cancel, keyboard shortcuts (`←`/`→`,
  `1`/`2`, `u`, `esc`). Re-rank any item later the same way.
- **The path:** the List tab shows items as stops on a winding pixel road, #1 at the top.
  Click a card to open its detail view (full description, links with the cheapest one marked,
  days on the list, actions). On phones the cards show just the title and price.
- **Age badges:** "New !" for items under 5 days old, "★ Proven want" for items on the
  list more than 30 days.
- **Needs & wants (optional):** split the list into two rankings; you're never asked to
  weigh a need against a want. Merge back with a guided merge or a simple interleave.
- **Categories:** one optional category per item. Filter the list by category; ranks then
  count within the category (#1, #2, …).
- **Budget filter:** type an amount and the items you can afford move to the top in rank
  order; the rest stay in order under a budget line.
- **Accounts:** sign up with your phone number, full name and a password. Each account has
  one list. Make it **public** and people can find it from the home page with your phone
  number and full name; **private** lists can't be found at all (share links still work).
  Change your password or delete your account (and its whole list) in Settings.
- **Sharing:** a read-only link for the whole list, plus optional links for single
  categories (e.g. a housewarming registry) that never send the rest of your list.
- **Stats:** running totals, how far a budget gets you in rank order, the best set for the
  money (knapsack), value per dollar, cumulative cost chart, per-category breakdown.
- **History:** purchased and removed items, spending per month, put items back on the list.

## Run it locally

```sh
cp .env.example .env        # optional
docker compose up --build   # http://localhost:8080
```

Data lives in SQLite at `/data/moneyline.db`, inside the `moneyline-data` Docker volume,
so it survives restarts and rebuilds. `docker compose down -v` deletes it.

Static files are baked into the image, so rebuild (`docker compose up --build -d`) after
changing anything under `app/`.

## Configuration (`.env`)

| Variable | Purpose |
|---|---|
| `COOKIE_SECURE` | Set to `1` when served over HTTPS (behind the tunnel). |
| `TUNNEL_TOKEN` | Cloudflare Tunnel token, only used with `--profile tunnel`. |

## Production (Cloudflare Tunnel)

1. Create a tunnel in Cloudflare Zero Trust and point its public hostname at `http://app:8000`.
2. In `.env`, set `TUNNEL_TOKEN` and `COOKIE_SECURE=1`.
3. Remove the `ports:` mapping from `compose.yml` so nothing is published on the host.
4. `docker compose --profile tunnel up -d --build`

## Layout

- `app/main.py`: FastAPI JSON API, owner auth, share endpoints, static files
- `app/db.py`: SQLite schema, migrations, and rank helpers (ranks are contiguous per list)
- `app/static/`: vanilla JS frontend with no build step
  - `app.js`: home page (log in, sign up, find a list) and the owner view (list, comparison flow, stats, history, settings)
  - `share.js`: public read-only share page
  - `common.js`: shared rendering (the path, detail view, filters, badges, mascot)
  - `style.css`: the whole retro pixel-arcade theme

Comparisons run in the browser. The server only receives the final position, so undo and
cancel never touch the database.
