"""SQLite storage. The database file lives in DATA_DIR (a mounted volume in Docker)."""

import os
import secrets
import sqlite3
from contextlib import contextmanager
from pathlib import Path

DATA_DIR = Path(os.environ.get("DATA_DIR", "./data"))
DB_PATH = DATA_DIR / "moneyline.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS categories (
    id     INTEGER PRIMARY KEY AUTOINCREMENT,
    name   TEXT NOT NULL UNIQUE COLLATE NOCASE,
    color  TEXT NOT NULL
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
    category_id  INTEGER REFERENCES categories (id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS items_rank ON items (status, list, rank);

CREATE TABLE IF NOT EXISTS links (
    id       INTEGER PRIMARY KEY AUTOINCREMENT,
    item_id  INTEGER NOT NULL REFERENCES items (id) ON DELETE CASCADE,
    url      TEXT NOT NULL,
    label    TEXT NOT NULL DEFAULT '',
    price    REAL
);
CREATE INDEX IF NOT EXISTS links_item ON links (item_id);
"""

DEFAULT_SETTINGS = {
    "split": "0",
    "budget": "",
    "curve": "linear",
}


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
        for key, value in DEFAULT_SETTINGS.items():
            conn.execute("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (key, value))
        # Secrets are generated once and kept in the database so they survive restarts.
        conn.execute(
            "INSERT OR IGNORE INTO settings (key, value) VALUES ('share_token', ?)",
            (secrets.token_urlsafe(18),),
        )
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
    return row["value"] if row else DEFAULT_SETTINGS.get(key, "")


def set_setting(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?) "
        "ON CONFLICT (key) DO UPDATE SET value = excluded.value",
        (key, value),
    )


# --- Ranking helpers -------------------------------------------------------------
# Ranks are 0-based and contiguous within (list, status='active'). Every mutation reads
# the ordered ids, changes the Python list, and writes the ranks back. Lists are small
# (a personal wishlist), so this is simpler and safer than shifting ranks with SQL.


def ordered_ids(conn: sqlite3.Connection, list_name: str) -> list[int]:
    rows = conn.execute(
        "SELECT id FROM items WHERE status = 'active' AND list = ? ORDER BY rank, id",
        (list_name,),
    ).fetchall()
    return [r["id"] for r in rows]


def write_ranks(conn: sqlite3.Connection, list_name: str, ids: list[int]) -> None:
    for rank, item_id in enumerate(ids):
        conn.execute("UPDATE items SET rank = ?, list = ? WHERE id = ?", (rank, list_name, item_id))


def place(conn: sqlite3.Connection, item_id: int, list_name: str, position: int) -> None:
    """Put an active item at `position` in `list_name`, taking it out of wherever it was."""
    row = conn.execute("SELECT list FROM items WHERE id = ?", (item_id,)).fetchone()
    old_list = row["list"]
    if old_list != list_name:
        write_ranks(conn, old_list, [i for i in ordered_ids(conn, old_list) if i != item_id])
    ids = [i for i in ordered_ids(conn, list_name) if i != item_id]
    position = max(0, min(position, len(ids)))
    ids.insert(position, item_id)
    write_ranks(conn, list_name, ids)


def close_gap(conn: sqlite3.Connection, list_name: str) -> None:
    write_ranks(conn, list_name, ordered_ids(conn, list_name))


def migrate(conn: sqlite3.Connection) -> None:
    """Bring databases made by older versions up to the current schema."""
    item_cols = {r["name"] for r in conn.execute("PRAGMA table_info(items)")}
    if "category_id" not in item_cols:
        conn.execute(
            "ALTER TABLE items ADD COLUMN category_id INTEGER REFERENCES categories (id) ON DELETE SET NULL"
        )
