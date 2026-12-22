# Handoff

Where Moneyline stands, how it fits together, and what to watch out for. Read
[README.md](README.md) for running it and [CONCEPT.md](CONCEPT.md) for the product idea.

_Last updated: 2026-12-21._

## Status

A working multi-account app (one list per account), tested by hand on localhost. Everything in the CONCEPT.md v1
scope is built, plus categories, category share links, the path view, item detail view,
age badges and a per-item budget filter. **There are no automated tests yet** (see
[Testing](#testing)).

Not yet deployed behind the Cloudflare tunnel; the compose setup for it exists but hasn't
been run against a real tunnel.

## Stack

- **Backend:** Python 3.12, FastAPI, Uvicorn, SQLite through the stdlib `sqlite3` module (no ORM).
- **Frontend:** plain HTML, CSS and ES modules. No framework, no build step, no npm.
- **Fonts:** Silkscreen (headings) and VT323 (body), loaded from Google Fonts.
- **Deploy:** one Docker image (`Dockerfile`), `compose.yml` with an optional `cloudflared`
  service under the `tunnel` profile. Data in the `moneyline-data` volume at `/data`.

## Files

| Path | What it is |
|---|---|
| `app/main.py` | All HTTP routes: accounts and sessions, find-a-list, owner API, share API, static files, cache header middleware, rate limiting. |
| `app/db.py` | Schema, `migrate()`, connection/transaction helpers, rank helpers. |
| `app/static/index.html` | Owner page shell. |
| `app/static/app.js` | Logged-out home (log in, sign up, find a list), then the owner app: boot and routing, modals, comparison engines, item form, list, stats, history, settings. Sections are marked with `// ===` banners. |
| `app/static/share.html`, `share.js` | Public share page (full list or one category). |
| `app/static/demo.html`, `demo.js` | The demo linked from the home page: an example list with an 8-step guide (ranking, budget, stats, sharing, RSVPs, history). Browser only, no API calls, nothing saved. |
| `app/static/common.js` | Shared by both pages: API helper, toasts, mascot, item rendering, the path (`pathHtml`, `drawPaths`), detail view (`openDetail`), budget and category filters, age badges, category scoping. |
| `app/static/style.css` | The whole theme. Newer sections are appended at the end, each under a `/* --- name --- */` banner. |
| `compose.yml`, `Dockerfile`, `.env.example` | Container setup. |

## Data model

SQLite, created and migrated on startup by `db.init()`.

- **`users`**: one per account, one list each. `phone` (E.164, unique, the login and the
  find key), `name` (full name as typed), `password_hash` (scrypt), `is_public`,
  `share_token` (full-list link), and the list settings `split`, `budget`, `curve`.
- **`items`**: `user_id`, `title`, `description`, `price` (hand-entered, nullable), `list`
  (`all`, or `need`/`want` when split), `rank`, `status` (`active`/`purchased`/`removed`),
  `created_at`, `closed_at`, `category_id` (nullable).
- **`links`**: 0..n per item: `url`, `label`, `price`.
- **`categories`**: `user_id`, `name` (unique per account, case-insensitive), `color` (`#rrggbb`).
- **`share_links`**: one per category: `token`, `category_id` (deleted with the category). Owned
  through the category's `user_id`.
- **`rsvps`**: at most one per item: `item_id` (primary key), `name` (as the visitor typed it),
  `key_hash` (sha256 of the visitor's cancel key), `created_at`. Visitors have no accounts.
- **`item_images`**: at most one picture per item: `item_id` (primary key), `mime`, `data`
  (BLOB), `version` (random, new on each upload, put in the URL as `?v=` so browsers can cache).
- **`settings`**: key/value, deployment-wide: only `session_secret` now.

**Effective price** (computed in `item_rows()`): the hand-entered price if set, else the
cheapest link price, else none.

**Migrations:** `db.migrate()` adds columns that older databases lack (`items.category_id`,
`items.user_id`) and rebuilds `categories` once to make names unique per account (with
foreign keys off, so items keep their categories and category links survive).
**Upgrading a single-user database:** its rows have no `user_id`; the **first account to sign
up adopts them** (`db.adopt_legacy_data`), along with the old `split`/`budget`/`curve` and the
old full-list share token, so existing share links keep working. New tables come from `CREATE TABLE IF NOT EXISTS` in `SCHEMA`. Add
any new column the same way: schema for new databases, `migrate()` for existing ones.

## How ranking works

- Ranks are stored as integers `0..n-1`, contiguous within each `(user, list, status='active')`.
- Every change (`place()`, `close_gap()` in `db.py`) reads the list's ids in order, edits
  the Python list, and writes all ranks back inside one `BEGIN IMMEDIATE` transaction.
  Simple and safe for a personal list; it's a few dozen writes.
- The **comparison flow runs entirely in the browser** (`InsertSearch` and `MergeSearch`
  in `app.js`). The server only gets the final position, via `POST /api/items` or
  `POST /api/items/{id}/place`. Undo and cancel never touch the database.
- Re-rank, move between need/want, and restore from history all reuse `findPosition()`
  and end in `/place`.
- **Category rank is computed on the fly, never stored.** `scopeToCategory()` in
  `common.js` filters an ordered list and renumbers it. The overall ranking is always what's
  stored and what comparisons use.

## Sharing and privacy rules

- **Full-list link:** `/s/{users.share_token}`. Sends every active item and all
  category names.
- **Category link:** `/s/{share_links.token}`. `GET /api/share/{token}` checks the full
  token first, then `share_links`.
- **Rule for category links (keep this if you touch the share API):** the server sends
  only that category's items and only that category's name, with ranks **renumbered on
  the server**. Filtering in the browser would leak the rest of the list through the page's
  data, and overall ranks with gaps (#2, #5, #9) would show hidden items exist.
- Share payloads are limited by `PUBLIC_FIELDS` in `main.py`. The hand-entered `price` is
  not sent, only `effective_price`.
- Making a new link or turning one off kills the old token immediately.

## RSVPs ("I'll get this")

- On the share page, the RSVP button is only in an item's **detail view** (the opened card),
  never on the path. The visitor types a name; the server returns a random key, kept in
  `localStorage` (`ml-rsvps`), which is the only way to cancel. Another device or a cleared
  browser can't cancel.
- Items carry `pending: bool` everywhere (owner state and share payloads). Pending items are
  grayed out on both pages, with a "⏳ Pending" tag. Other visitors can't RSVP a pending item (409).
- **The buyer's name never goes out with the list.** The owner gets it only from
  `GET /api/items/{id}/buyer`, which the detail view calls after "🙈 Buyer hidden" and a
  "Reveal buyer?" confirm. Revealing isn't remembered: it's hidden again next time.
- RSVP routes check the item is active and visible through that token (a category link
  can't RSVP items outside its category; same 404 either way).
- **Got it / Remove keep the RSVP**, so History shows a "🎁 RSVP'd" tag and the same
  Buyer hidden → Reveal buyer? button (for thank-yous). The item leaves the share page.
- **Restoring from History clears the RSVP** (`place_item`, only when the item wasn't
  active), after a confirm in the UI, since the buyer's name goes with it. Re-ranking or
  moving an active item keeps it.
- Visitors' browsers forget an RSVP once the item isn't pending, or isn't on the list any
  more. "Not on the list" only counts for RSVPs made through the same link (each saved
  RSVP records its token), since a category link can't see the rest of the list.
- Not built: the owner clearing an RSVP on an active item.

## Item pictures

- One optional picture per item, stored as a BLOB in `item_images` (so the database stays
  the only thing to back up). Set in the item form: drag and drop (anywhere on the dialog),
  paste, or the file picker. Nothing uploads until the form is saved; for a new item, the
  picture goes up after `POST /api/items` returns its id (the comparison screen shows it
  from a local object URL).
- The browser shrinks pictures before upload (`prepareImage` in `app.js`): anything over
  1600px on a side or 1.5 MB is redrawn at ≤1600px as WebP (JPEG fallback). Small files
  go as they are, so small GIFs stay animated.
- The server (`PUT /api/items/{id}/image`, raw image body, no multipart) caps the size at
  5 MB and checks the bytes are PNG, JPEG, GIF or WebP (`sniff_image`); the browser's
  Content-Type is ignored. **Never allow SVG** (it can carry script). Responses send
  `nosniff` and a sandboxing CSP.
- Items carry `image_url` (or null). The owner's points at `/api/items/{id}/image`
  (session required); share payloads swap in `/api/share/{token}/items/{id}/image`, which
  goes through `shared_item()`, so a picture is only served while its item is active and
  visible through that token (a category link can't fetch other categories' pictures).
- Cards show a fixed-size 64px thumbnail (fixed so loading doesn't shift the measured
  path); the detail view shows it large, linking to full size.

## Accounts and auth

- **Sign-up** (`POST /api/register`): full name (at least two words), phone number, password,
  public/private checkbox (private by default). It logs you in.
- **Phone numbers:** a 1–3 digit country code plus a 10-digit number, stored as E.164
  (`+15551234567`). `normalize_phone()` strips formatting, a retyped country code and a
  leading trunk `0`. It's the account's unique ID and the login name.
- **Passwords** (`check_password()`): 10–128 characters; under 16 characters needs 3 of
  lowercase/uppercase/digits/symbols; at least 5 distinct characters; not on a small common
  list; must not contain the phone number or a part of the name. Hashed with stdlib
  `hashlib.scrypt` (n=2^14, r=8, p=1, 16-byte salt).
- **Sessions:** the cookie is `<user id>.<HMAC(session_secret, id:password_hash)>`,
  `httponly`, `SameSite=Strict`, 90 days. Nothing is stored server-side; a password change
  would log that account out everywhere.
- **Password change** (`PUT /api/account/password`) needs the current password and runs the
  same rules on the new one. Because sessions are signed with the hash, every other device is
  logged out; this one gets a new cookie.
- **Account deletion** (`DELETE /api/account`) needs the password. It deletes the user's links,
  items, category links, categories and the user row with explicit `DELETE`s (not relying on
  `ON DELETE CASCADE`), clears the cookie, and frees the phone number for a new sign-up.
  Password re-checks share a per-account limit of 10 per 5 min.
- **Logging out:** the **ME** box at the right end of the tabs opens a dropdown with Log out
  (also in Settings → Account). `/login` redirects to `/`, which is where the log-in form is.
- **Login** checks a dummy hash when the number has no account, so timing doesn't reveal
  which numbers are registered. The error is the same for either mistake.
- **Owner routes** take `user=Depends(current_user)`, and **every query that takes an id from
  the request also filters on `user_id`**. Keep that rule for any new route: an item id or
  category id alone must never be enough.
- **Rate limits** (in memory, per IP, `rate_limit()`): login 10 per 5 min, find 20 per 10 min,
  sign-up 10 per hour counted only once the form is valid. They reset on restart and assume a
  single process.

## Finding a list

- The home page offers **Log in** or **Find a list**. Finding needs the phone number **and**
  the owner's full name; names match ignoring case, accents, punctuation and extra spaces
  (`name_key()`).
- `POST /api/find` returns the account's full-list share token and the page goes to `/s/{token}`.
- **Private accounts can't be found at all.** A private account, an unknown number and a wrong
  name all get the same 404 with the same text, so the endpoint can't be used to check
  whether a number has an account.
- Share links (full and category) still work for private accounts: they're something the
  owner hands out on purpose. Going private doesn't revoke a link a visitor already got by
  finding the list; making a new link in Settings does.
- Still to come (from the request that added accounts): public/private scoping on items
  and/or categories.

## API

Owner routes need the session cookie and act only on that account's list.

| Method and path | Purpose |
|---|---|
| `GET /api/me` | `{user: {name, phone, is_public} | null}` |
| `POST /api/register` | Make an account and log in (`name`, `country`, `phone`, `password`, `is_public`) |
| `POST /api/login`, `POST /api/logout` | Session cookie (`country`, `phone`, `password`) |
| `PUT /api/account` | Change `is_public` |
| `PUT /api/account/password` | `{current, new}`; logs out other devices |
| `DELETE /api/account` | `{password}`; deletes the account and its whole list |
| `POST /api/find` | `{country, phone, name}` → `{token}` for a public list, else 404 |
| `GET /api/state` | Settings, categories, category links, active items by list |
| `GET /api/history` | Purchased and removed items |
| `POST /api/items` | Create at a position (`list`, `position`, fields) |
| `PUT /api/items/{id}` | Edit fields (not rank) |
| `POST /api/items/{id}/place` | Re-rank, move list, or restore (`list`, `position`) |
| `POST /api/items/{id}/status` | `purchased` or `removed` |
| `DELETE /api/items/{id}` | Delete permanently |
| `PUT /api/settings` | Stats budget, value curve |
| `POST /api/split` | Split on (tags every item) or off (merged order) |
| `POST /api/share/rotate` | New full-list token |
| `POST /api/categories`, `PUT/DELETE /api/categories/{id}` | Manage categories |
| `POST/DELETE /api/categories/{id}/share` | Make or replace, or turn off, a category link |
| `GET /api/share/{token}` | Public share payload (full or one category) |
| `POST /api/share/{token}/items/{id}/rsvp` | Visitor RSVP (`name`) → `{key}`; 409 if already pending |
| `DELETE /api/share/{token}/items/{id}/rsvp` | Cancel with `{key}` |
| `GET /api/items/{id}/buyer` | Owner only: who RSVP'd |
| `PUT/GET/DELETE /api/items/{id}/image` | Owner: set (raw image body), get or remove an item's picture |
| `GET /api/share/{token}/items/{id}/image` | Visitor: picture of an active item visible through that link |
| `GET /s/{token}` | Share page HTML |
| `GET /login` | Redirects to `/` (the home page has the log-in form) |
| `GET /healthz` | Health check (used by the Docker `HEALTHCHECK`) |

## Decisions so far

From CONCEPT.md's open questions, and later conversations:

| Question | Decision |
|---|---|
| Users | Many accounts per deployment, one list each. Phone number is the ID. |
| Ties | No "equal" answer. |
| Turning split off | The owner picks: guided merge (≤ w+n−1 questions) or interleave. |
| Price | Hand price wins; blank means the cheapest link price. |
| Rank-to-value curve | Owner chooses linear or top-heavy (0.8^rank) on the Stats tab. |
| Owner auth | Per-account phone number + password. |
| Finding lists | Phone number + full name, public accounts only. Private is the sign-up default. |
| Claiming | Built as RSVPs: no visitor accounts, name only; buyer hidden from the owner until revealed. |
| Categories | One per item (keeps filtering and per-category totals simple). |
| Rank under a category filter | Category rank only, no overall rank shown. |
| Rank storage | Integer column, renumbered on change. A linked list was considered and rejected: it needs recursive queries to read, can corrupt silently (cycles, dangling pointers), and doesn't help category rank, which is computed anyway. If writes ever matter, use gapped ranks. |
| Two budgets | The **Stats budget** (saved) answers "I have $X, how far down the list in rank order?" The **List/share budget field** (not saved) moves items priced at or under $X to the top. They're intentionally different. |
| Unpriced items under a budget filter | Placed under the budget line, since they can't be shown to fit. |
| Age badges | "New !" under 5 days, "★ Proven want" over 30 days (`NEW_DAYS`, `PROVEN_DAYS` in `common.js`). |

## Design

Inspired by the style of krillion.io (its stylesheet was studied for approach, not
copied): dark night background, pixel fonts, square corners, stacked ring borders
(`box-shadow: 0 0 0 2px ink, 0 0 0 4px edge`), hard offset drop shadows, neon glows,
faint scanlines, snappy `cubic-bezier(.34,1.56,.64,1)` motion. The palette is our own:
navy (`--ink`, `--panel`), gold `--gold` (primary and money), mint `--mint` (needs, good),
pink `--pink` (wants). The mascot is "Penny", a pixel coin drawn from a character grid
in `common.js` (`penny()`).

The path is an SVG drawn by `drawPaths()` **after** layout, measured with
`offsetLeft/offsetTop` (not `getBoundingClientRect`, which the entrance animation would
skew). It redraws on resize and once web fonts load (`keepPathsDrawn`). If you change
card layout, the road follows automatically.

Phones (800px and narrower) get a simpler version: small path cards, one row of tabs, a
Filter button and plain wording. The laptop design should stay as it is, so phone changes
go in the phone block at the end of `style.css`, or use `forScreen()` / `isPhone()` in
`common.js`.

`prefers-reduced-motion` turns off all animation.

## Gotchas

- **Rebuild after frontend edits.** Static files are copied into the image.
- **Navigating to the same URL with a different `#hash` doesn't reload the page,** so you
  keep running the old JS. Use a real reload. Static responses send `Cache-Control:
  no-cache` (see `no_stale_assets` in `main.py`), so a normal reload gets new files.
- **Dark Reader** (a browser extension) recolors the site into washed-out grays. Both
  pages include `<meta name="darkreader-lock">` to stop it. Keep it in any new page.
- **Stacking:** cards animate in, which gives each its own stacking layer. An open `⋯` menu
  lifts its whole `.stop` with `.stop:has(.menu-pop:not(.hidden)) { z-index: 30 }`. New
  popovers inside cards need the same treatment.
- **Compose interpolation:** `${TUNNEL_TOKEN:-}` must keep its default, or `docker
  compose up` fails even when the tunnel profile is off.
- **Times are UTC** in the database (`datetime('now')`); `daysSince()` handles it.
- **Ports in production:** `compose.yml` publishes `127.0.0.1:8080`; remove that mapping
  when running behind the tunnel.

## Testing

There is no test suite. Everything so far was checked by hand: `curl` against the API, and
clicking through in Chrome.

To test without touching real data, run a throwaway container on another port with its
own volume, seed it through the API, and remove it afterwards:

```sh
docker compose build
docker run -d --rm --name ml-test -p 127.0.0.1:8099:8000 -v ml-test-data:/data moneyline-app
# seed: curl -H 'Content-Type: application/json' -d '{"title":"Tent","price":240,"position":0}' localhost:8099/api/items
docker stop ml-test && docker volume rm ml-test-data
```

To check age badges, backdate items inside the test container:
`docker exec ml-test python -c "import sqlite3; c=sqlite3.connect('/data/moneyline.db'); c.execute(\"update items set created_at=datetime('now','-45 days') where id=1\"); c.commit()"`

**Good first tests to add** (pytest with FastAPI's `TestClient` and a temp `DATA_DIR`):
1. `place()` keeps ranks contiguous through insert, move, purchase, restore, delete.
2. Split on keeps relative order; split off rejects an order missing an item.
3. A category share payload contains no other items or category names, and its ranks start at 0.
4. A replaced or turned-off share token returns 404.
5. Auth: owner routes return 401 without the cookie; one account can't read or change another's items, categories or links.
6. Find: private, unknown and wrong-name lookups return identical 404s.

Not yet checked visually: the split needs/wants layout with the path, phone-width
layouts, and a long list (50+ items).

## Known limitations

- No password reset: a forgotten password means a lost list (there's no SMS or email to
  verify with). Phone numbers aren't verified, so anyone can sign up with any number.
- `OWNER_PASSWORD` is gone; a warning is logged if it's still set.
- No automated tests.
- Fonts load from Google Fonts, so share-page visitors contact Google. Self-host the two
  fonts under `app/static/` to avoid that.
- The share page doesn't receive the hand-entered price, so the detail view can say
  "cheapest link saves $30" next to a hand-entered price that differs from the links.
- "Buying in rank order" on Stats counts unpriced items in its item count.
- Budget and category filters reset on reload (by design for now).
- "Uncategorized" can't be shared as its own link.
- Cooling-off is based on age only; rank history isn't tracked, so "held or slipped in
  rank" from CONCEPT.md isn't possible yet. That needs a rank-history table written by
  `write_ranks()`.
- No drag-and-drop manual reordering.
- `db.init()` uses `with connect() as conn`, which commits but doesn't close the connection
  (harmless at startup).

## Ideas and next steps

- Self-host the fonts.
- Pictures: more than one per item, or fetching one from a product link.
- A pytest suite (see the list above).
- Rank history, for "still top 5 after 30 days" and "slipped from #3 to #12".
- Drag-and-drop for small fixes.
- Remember the filters in the URL (`?cat=…&budget=…`), so a buyer can share a filtered view.
- Price scraping and price-drop alerts (explicitly "later" in CONCEPT.md).
