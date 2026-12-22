"""SQLite storage. The database file lives in DATA_DIR (a mounted volume in Docker)."""

import os
import secrets
import sqlite3
from contextlib import contextmanager
from pathlib import Path

DATA_DIR = Path(os.environ.get("DATA_DIR", "./data"))
DB_PATH = DATA_DIR / "moneyline.db"

SCHEMA = """
-- Deployment-wide values only (session_secret). Per-list settings live on users.
-- Databases from the single-user version also hold split/budget/curve/share_token here,
-- which the first account to sign up adopts (see adopt_legacy_data).
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

-- One account = one list. The phone number (E.164, e.g. +15551234567) is what people
-- log in with and what visitors use to find a public list.
CREATE TABLE IF NOT EXISTS users (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    phone          TEXT NOT NULL UNIQUE,
    name           TEXT NOT NULL,
    password_hash  TEXT NOT NULL,
    is_public      INTEGER NOT NULL DEFAULT 0,
    share_token    TEXT NOT NULL UNIQUE,
    split          INTEGER NOT NULL DEFAULT 0,
    budget         REAL,
    curve          TEXT NOT NULL DEFAULT 'linear',
    created_at     TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS categories (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id  INTEGER REFERENCES users (id) ON DELETE CASCADE,
    name     TEXT NOT NULL COLLATE NOCASE,
    color    TEXT NOT NULL,
    UNIQUE (user_id, name)
);

CREATE TABLE IF NOT EXISTS items (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    title        TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    list         TEXT NOT NULL DEFAULT 'all' CHECK (list IN ('all', 'want', 'need')),
    price        REAL,
    rank         INTEGER,
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'purchased', 'removed')),
    created_at   TEXT NOT NULL DEFAULT (datetime('now')),
    closed_at    TEXT,
    category_id  INTEGER REFERENCES categories (id) ON DELETE SET NULL,
    user_id      INTEGER REFERENCES users (id) ON DELETE CASCADE
);

-- Share links scoped to one category (the full-list link is users.share_token).
-- One link per category; deleting the category deletes its link.
CREATE TABLE IF NOT EXISTS share_links (
    token        TEXT PRIMARY KEY,
    category_id  INTEGER NOT NULL UNIQUE REFERENCES categories (id) ON DELETE CASCADE,
    created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS links (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id  INTEGER NOT NULL REFERENCES items (id) ON DELETE CASCADE,
    url      TEXT NOT NULL,
    label    TEXT NOT NULL DEFAULT '',
    price    REAL
);
CREATE INDEX IF NOT EXISTS links_item ON links (item_id);

-- A visitor's "I'll get this" on a shared item. At most one per item. Visitors have no
-- account: they give a name, and get a secret key (only its hash is stored) that lets
-- them take the RSVP back. The name is shown to the owner only on request.
CREATE TABLE IF NOT EXISTS rsvps (
    item_id     INTEGER PRIMARY KEY REFERENCES items (id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    key_hash    TEXT NOT NULL,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

-- At most one picture per item, kept in the database so backups stay one file.
-- version changes on every upload and goes in the image URL, so browsers can cache it.
CREATE TABLE IF NOT EXISTS item_images (
    item_id  INTEGER PRIMARY KEY REFERENCES items (id) ON DELETE CASCADE,
    mime     TEXT NOT NULL,
    data     BLOB NOT NULL,
    version  TEXT NOT NULL
);
"""



def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, isolation_level=None)  # autocommit; explicit transactions below
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 5000")
    return conn


def init() -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    with connect() as conn:
        conn.executescript(SCHEMA)
        migrate(conn)
        # Generated once and kept in the database so sessions survive restarts.
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES ('session_secret', ?)",
            (secrets.token_hex(32),),
        )


@contextmanager
def tx():
    """A connection with one IMMEDIATE transaction: commits on success, rolls back on error."""
    conn = connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        yield conn
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()


@contextmanager
def read():
    conn = connect()
    try:
        yield conn
    finally:
        conn.close()


def get_setting(conn: sqlite3.Connection, key: str) -> str:
    row = conn.execute("SELECT value FROM settings WHERE key = ?", (key,)).fetchone()
    return row["value"] if row else ""


def set_setting(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) "
        "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        (key, value),
    )


# --- Ranking helpers -------------------------------------------------------------
# Ranks are 0-based and contiguous within (user, list, status='active'). Every mutation reads
# the ordered ids, changes the Python list, and writes the ranks back. Lists are small
# (a personal wishlist), so this is simpler and safer than shifting ranks with SQL.


def ordered_ids(conn: sqlite3.Connection, user_id: int, list_name: str) -> list[int]:
    rows = conn.execute(
        "SELECT id FROM items WHERE user_id = ? AND status = 'active' AND list = ? ORDER BY rank, id",
        (user_id, list_name),
    ).fetchall()
    return [r["id"] for r in rows]


def write_ranks(conn: sqlite3.Connection, list_name: str, ids: list[int]) -> None:
    for rank, item_id in enumerate(ids):
        conn.execute("UPDATE items SET rank = ?, list = ? WHERE id = ?", (rank, list_name, item_id))


def place(conn: sqlite3.Connection, user_id: int, item_id: int, list_name: str, position: int) -> None:
    """Put an active item at `position` in `list_name`, taking it out of wherever it was."""
    row = conn.execute("SELECT list FROM items WHERE id = ? AND user_id = ?", (item_id, user_id)).fetchone()
    old_list = row["list"]
    if old_list != list_name:
        write_ranks(conn, old_list, [i for i in ordered_ids(conn, user_id, old_list) if i != item_id])
    ids = [i for i in ordered_ids(conn, user_id, list_name) if i != item_id]
    position = max(0, min(position, len(ids)))
    ids.insert(position, item_id)
    write_ranks(conn, list_name, ids)


def close_gap(conn: sqlite3.Connection, user_id: int, list_name: str) -> None:
    write_ranks(conn, list_name, ordered_ids(conn, user_id, list_name))


def migrate(conn: sqlite3.Connection) -> None:
    """Bring databases made by older versions up to the current schema."""
    item_cols = {r["name"] for r in conn.execute("PRAGMA table_info(items)")}
    if "category_id" not in item_cols:
        conn.execute(
            "ALTER TABLE items ADD COLUMN category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL"
        )
    if "user_id" not in item_cols:
        conn.execute("ALTER TABLE items ADD COLUMN user_id INTEGER REFERENCES users (id) ON DELETE CASCADE")

    cat_cols = {r["name"] for r in conn.execute("PRAGMA table_info(categories)")}
    if "user_id" not in cat_cols:
        # Category names were unique across the whole database; now they're unique per
        # account. SQLite can't change a constraint in place, so rebuild the table.
        # Foreign keys must be off, or dropping the old table would null every item's
        # category and cascade-delete every category share link.
        conn.execute("PRAGMA foreign_keys = OFF")
        conn.executescript("""
            BEGIN;
            CREATE TABLE categories_new (
                id       INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id  INTEGER REFERENCES users (id) ON DELETE CASCADE,
                name     TEXT NOT NULL COLLATE NOCASE,
                color    TEXT NOT NULL,
                UNIQUE (user_id, name)
            );
            INSERT INTO categories_new (id, name, color) SELECT id, name, color FROM categories;
            DROP TABLE categories;
            ALTER TABLE categories_new RENAME TO categories;
            COMMIT;
        """)
        conn.execute("PRAGMA foreign_keys = ON")

    conn.execute("DROP INDEX IF EXISTS items_rank")
    conn.execute("CREATE INDEX IF NOT EXISTS items_user_rank ON items (user_id, status, list, rank)")


def adopt_legacy_data(conn: sqlite3.Connection, user_id: int) -> None:
    """Give the list made before accounts existed (rows with no user) to this account.

    Called when the first account signs up, so upgrading a single-user deployment keeps
    its items, categories, category links, settings and full-list share link.
    """
    conn.execute("UPDATE items SET user_id = ? WHERE user_id IS NULL", (user_id,))
    conn.execute("UPDATE categories SET user_id = ? WHERE user_id IS NULL", (user_id,))
    legacy = {r["key"]: r["value"] for r in conn.execute(
        "SELECT key, value FROM settings WHERE key IN ('split', 'budget', 'curve', 'share_token')"
    )}
    if "split" in legacy:
        conn.execute("UPDATE users SET split = ? WHERE id = ?", (int(legacy["split"] == "1"), user_id))
    if legacy.get("budget"):
        conn.execute("UPDATE users SET budget = ? WHERE id = ?", (float(legacy["budget"]), user_id))
    if legacy.get("curve") in ("linear", "exponential"):
        conn.execute("UPDATE users SET curve = ? WHERE id = ?", (legacy["curve"], user_id))
    if legacy.get("share_token"):
        conn.execute("UPDATE users SET share_token = ? WHERE id = ?", (legacy["share_token"], user_id))
    conn.execute("DELETE FROM settings WHERE key IN ('split', 'budget', 'curve', 'share_token')")
