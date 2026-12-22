# Ranked Wishlist: Concept

## One-liner
Charger
no price
· new today
￼⋯
2
Espresso machine
$400.00
A wishlist that won't let you add an item without saying how much you want it
compared to everything else. You end up with a strictly ordered list. You can
check it against your budget, and the people you share it with can see right
away what to buy.

## Problem

Normal wishlists are unordered piles. When everything is a "want", nothing is a
priority:

- **For me:** it's hard to decide what to buy next, or whether something new is
  worth more than what's already on the list.
- **For gift-givers:** they can't tell a passing idea from a thing I actually
  need, so they guess.

## Core idea: ranking by comparison

Rating each item (1–5 stars, high/medium/low) doesn't work: people inflate
scores, and every rating ends up a 4. Answering "do you want A more than B?" is
easy and honest. The app ranks items with a binary search over the list that's
already ranked.

### Insertion flow

1. The user enters a new item (see [Item model](#item-model)).
2. The app shows the item at the **middle** of the current ranked list and asks:
   **"Do you want _New Item_ more or less than _Shown Item_?"**
3. Depending on the answer, it drops the half that doesn't apply and shows the
   middle item of the half that's left.
4. Repeat until the range is empty. The new item goes into that spot.

A list of `n` items takes at most `⌈log₂(n+1)⌉` comparisons:

| Items on list | Max comparisons |
|---:|---:|
| 7 | 3 |
| 31 | 5 |
| 127 | 7 |
| 1,000 | 10 |

The first item takes no comparisons. The second takes one.

### Comparison screen

- Shows both items side by side with title, price (if known) and the first line
  of the description, so the user is comparing real things, not names.
- Two large buttons, **More** and **Less**. Keyboard: `←` / `→` or `1` / `2`.
- A progress hint: "About 3 more questions".
- **Undo** steps back one comparison. **Cancel** drops the insert completely.
- There is no "equal" option. A tie has to be broken now, which is the whole
  point. (We could revisit this, see [Open questions](#open-questions).)

### Changing the ranking later

- **Re-rank item:** take an item out and run the insertion flow for it again.
  Useful when your priorities change.
- **Remove / Mark purchased:** the item leaves the active list and every item
  below it moves up one place. Purchased items go into a history (used for
  statistics).
- **Manual override (maybe):** drag and drop for small fixes. It skips the
  comparison process, so it could be an advanced or optional feature.

## Item model

| Field | Required | Notes |
|---|---|---|
| Title | yes | Short name. |
| Description | no | Free text: size, color, why I want it, etc. |
| Links | no, 0..n | Each link has a URL, an optional label ("Amazon", "REI") and an optional price. You can add and remove links freely. |
| List | yes when split is on | `want` or `need`, see below. |
| Price | no | Either entered by hand or taken from the cheapest link price. Needed for most statistics. |
| Rank | system | Position within its list. |
| Date added | system | Used for statistics ("still wanted after 30 days"). |
| Status | system | `active`, `purchased`, `removed`. |

## Wants and needs

The ranking can be split into two independent lists:

- **Needs:** things that would fix a real gap (worn-out boots, a replacement
  charger).
- **Wants:** everything else.

How it works:

- When split is on, you choose **Want** or **Need** when you add an item, and
  the binary-search comparisons happen **only within that list**. You never get
  asked to weigh a need against a want.
- The shared view shows two columns, so a gift-giver can say "I'll get their
  #1 need" or "I'll get something fun from the wants".
- **Turning split on** for an existing single list keeps the current order:
  each item gets tagged want or need, and each list keeps its items in the same
  relative order they had in the single list. No new comparisons are needed.
- **Turning split off** has to merge two rankings. The options are a guided
  merge (merge-sort style, at most `w + n − 1` comparisons) or a simple
  interleave that you fix up by hand afterwards. See open questions.
- An item can be moved from one list to the other, which re-runs the insertion
  flow in the destination list.

## Sharing

- The owner creates a **read-only share link** (unguessable URL). People with
  the link can see the ranked list(s), descriptions, links and prices, but they
  can't edit anything.
- **Claiming (proposed):** a viewer can mark an item "I'm getting this" so two
  people don't buy the same thing. By default claims are **hidden from the
  owner** to keep the surprise, and the owner's view shows only an
  "N items claimed" count, or nothing at all.

## Statistics: making a financially sound choice

The ranking says what I want most. Prices say what it costs. The stats combine
the two. Ideas, roughly in order of value:

1. **Budget cut-off:** "I have $X." Highlight how far down the ranked list
   that money gets me if I buy in rank order, and also the best set of items
   that fits the budget (a knapsack problem, with value taken from rank, below).
2. **Value per dollar:** turn rank into a score (e.g. the top item of `n` gets
   `n` points, or an exponential decay so the top few count much more), divide
   by price, and point out items that rank high but cost little ("easy wins")
   and items that rank low but cost a lot ("think again").
3. **Running totals:** cost of the top 3, top 5, top 10, and of the whole list.
   With split on, the total for needs vs. wants.
4. **Cumulative cost chart:** rank on the x-axis, running total on the y-axis.
   You can see where the expensive items sit.
5. **Cooling-off signal:** how long an item has been on the list and whether
   its rank has held or slipped. An item that stays in the top 5 for 30 days is
   a real want. Something added on impulse that has fallen to #20 is probably
   not.
6. **Best price across links:** the cheapest link for each item, and how much
   you'd save over the most expensive one.
7. **Purchase history:** total spent per month or year, and needs vs. wants
   spending over time.

Later, not v1: automatic price scraping or price-drop alerts for links, since
that is a separate project (scraping, rate limits, site terms).

## Hosting and deployment

- **App container:** the web app (backend + frontend) in one Docker image,
  storing data in a mounted volume (SQLite is enough for a single-user list).
- **Cloudflare Tunnel container:** `cloudflared` runs as a sidecar in the same
  `docker-compose.yml` and connects to the app over the internal Docker
  network. No ports exposed on the host in production. TLS and the public
  hostname come from Cloudflare.
- **Local development:** `docker compose up` with the app port published to
  `localhost`, and the tunnel service turned off (separate compose profile or
  override file). Local testing is the first target.
- **Access control:** the owner's edit view must not be public. Options:
  Cloudflare Access in front of the owner routes, or a simple login in the app.
  Share links stay public but can't be guessed.

## Scope for v1

**In:**
- Create, edit and delete items with title, description, 0..n links, and price.
- Binary-search insertion with undo and cancel.
- Re-rank, mark purchased, remove.
- Optional wants/needs split.
- Read-only share link.
- Basic stats: totals, budget cut-off, value per dollar.
- Docker + cloudflared compose setup, tested on localhost.

**Out (later):**
- Claiming / reservations (unless it's cheap to include).
- Price scraping and alerts.
- Multiple users / multiple lists per user.
- Mobile app (the web UI should still work well on a phone).

## Open questions

1. **Single user or multi-user?** Is this just my list, or should friends be
   able to sign up and make their own?
2. **One list or many?** For example "Birthday", "House", "Hobby gear", each
   ranked separately.
3. **Ties:** strictly no "equal" answer, or allow one that places the item next
   to the compared item?
4. **Turning split off:** guided merge (more questions, accurate result) or
   interleave and fix by hand?
5. **Claiming:** in v1? Hidden from the owner by default?
6. **Rank-to-value curve for stats:** linear, exponential, or user-adjustable?
7. **Price:** one price per item, a price per link, or both (item price
   defaults to the cheapest link)?
8. **Owner authentication:** Cloudflare Access, in-app login, or both?
9. **Tech stack:** no preference yet? A small backend (e.g. Python/FastAPI or
   Node) + SQLite + a lightweight frontend would fit the single-container goal.
