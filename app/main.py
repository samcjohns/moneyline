"""Moneyline: a ranked wishlist. FastAPI backend serving a JSON API and the static frontend."""

import hashlib
import hmac
import logging
import os
import re
import secrets
import sqlite3
import time
import unicodedata
from collections import defaultdict, deque
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal, Optional

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from . import db

log = logging.getLogger("moneyline")
STATIC = Path(__file__).parent / "static"
COOKIE = "ml_session"
# Set COOKIE_SECURE=1 when served over HTTPS (e.g. behind the Cloudflare tunnel).
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "0") == "1"


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init()
    if os.environ.get("OWNER_PASSWORD"):
        log.warning("OWNER_PASSWORD is no longer used: people sign up for accounts instead.")
    yield


app = FastAPI(title="Moneyline", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.middleware("http")
async def no_stale_assets(request: Request, call_next):
    # Revalidate every file on each load (cheap: ETag -> 304), so a rebuild shows up
    # right away instead of the browser serving a heuristically cached old copy.
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


# --- Rate limiting -----------------------------------------------------------------
# In memory, per client IP (uvicorn runs with --proxy-headers, so behind the tunnel this
# is the visitor's address). Enough for one process; it resets on restart.

_hits: dict[tuple[str, str], deque] = defaultdict(deque)


def rate_limit(request: Request, bucket: str, limit: int, window: int) -> None:
    now = time.monotonic()
    q = _hits[(bucket, request.client.host if request.client else "?")]
    while q and q[0] <= now - window:
        q.popleft()
    if len(q) >= limit:
        raise HTTPException(429, "Too many tries. Wait a few minutes and try again.")
    q.append(now)


# --- Phone numbers, names and passwords ----------------------------------------------


def normalize_phone(country: str, number: str) -> str:
    """Country code (1-3 digits) + a 10-digit number -> E.164, e.g. '+15551234567'."""
    cc = re.sub(r"\D", "", country)
    digits = re.sub(r"\D", "", number)
    if not re.fullmatch(r"[1-9]\d{0,2}", cc):
        raise HTTPException(400, "Enter a country code of 1 to 3 digits, like 1 or 44")
    if len(digits) == 10 + len(cc) and digits.startswith(cc):
        digits = digits[len(cc):]  # they typed the country code again
    elif len(digits) == 11 and digits.startswith("0"):
        digits = digits[1:]  # national trunk prefix, as in 07700 900123
    if len(digits) != 10:
        raise HTTPException(400, "Enter a 10-digit phone number (not counting the country code)")
    return f"+{cc}{digits}"


def clean_name(name: str) -> str:
    return " ".join(name.split())


def name_key(name: str) -> str:
    """How names are compared: case, accents, punctuation and spacing don't matter."""
    decomposed = unicodedata.normalize("NFKD", name)
    plain = "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()
    return " ".join(re.sub(r"[^\w\s]|_", " ", plain).split())


def check_full_name(name: str) -> str:
    name = clean_name(name)
    words = [w for w in name.split() if any(c.isalpha() for c in w)]
    if len(words) < 2:
        raise HTTPException(400, "Enter your full name: first and last")
    return name


COMMON_PASSWORDS = {
    "password", "password1", "password12", "password123", "password1234", "passw0rd",
    "qwertyuiop", "qwerty123", "1234567890", "0123456789", "iloveyou", "letmein123",
    "welcome123", "abc1234567", "1q2w3e4r5t", "qwerty1234", "trustno1", "changeme",
    "moneyline", "moneyline1", "wishlist", "wishlist1",
}


def check_password(pw: str, name: str, phone: str) -> None:
    """A 'safe' password: long, varied, and not built from the account's own details."""
    def bad(msg: str):
        raise HTTPException(400, msg)

    if len(pw) < 10:
        bad("Use a password of at least 10 characters")
    if len(pw) > 128:
        bad("Use a password of at most 128 characters")
    kinds = sum(bool(re.search(r, pw)) for r in (r"[a-z]", r"[A-Z]", r"\d", r"[^A-Za-z0-9]"))
    if len(pw) < 16 and kinds < 3:
        bad("Mix at least 3 of: lowercase, uppercase, numbers, symbols. Or use a passphrase of 16+ characters")
    if len(set(pw)) < 5:
        bad("That password repeats too few characters")
    low = pw.casefold()
    if low in COMMON_PASSWORDS or re.sub(r"[\d\W_]+$", "", low) in COMMON_PASSWORDS:
        bad("That password is too common")
    if phone[-10:] in re.sub(r"\D", "", pw) or phone[-7:] in pw:
        bad("Don't use your phone number in your password")
    if any(len(part) >= 3 and part in low for part in name_key(name).split()):
        bad("Don't use your name in your password")


# scrypt from the standard library: memory-hard, no extra dependency.
SCRYPT = {"n": 2**14, "r": 8, "p": 1}


def hash_password(pw: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(pw.encode(), salt=salt, **SCRYPT, dklen=32)
    return f"scrypt${SCRYPT['n']}${SCRYPT['r']}${SCRYPT['p']}${salt.hex()}${digest.hex()}"


def verify_password(pw: str, stored: str) -> bool:
    _, n, r, p, salt, digest = stored.split("$")
    test = hashlib.scrypt(pw.encode(), salt=bytes.fromhex(salt), n=int(n), r=int(r), p=int(p), dklen=32)
    return hmac.compare_digest(test.hex(), digest)


# Checked against when the phone number has no account, so a wrong number takes as long
# as a wrong password and response times don't reveal who has an account.
DUMMY_HASH = hash_password(secrets.token_hex(16))


# --- Sessions --------------------------------------------------------------------
# The cookie is "<user id>.<HMAC of the id and password hash>". Nothing is stored
# server-side; changing the password (or the session secret) logs that account out.


def session_secret() -> bytes:
    with db.read() as conn:
        return db.get_setting(conn, "session_secret").encode()


def sign(user: sqlite3.Row) -> str:
    mac = hmac.new(session_secret(), f"{user['id']}:{user['password_hash']}".encode(), hashlib.sha256)
    return f"{user['id']}.{mac.hexdigest()}"


def session_user(request: Request) -> Optional[sqlite3.Row]:
    raw = request.cookies.get(COOKIE, "")
    uid, _, _ = raw.partition(".")
    if not uid.isdigit():
        return None
    with db.read() as conn:
        user = conn.execute("SELECT * FROM users WHERE id = ?", (int(uid),)).fetchone()
    if user and hmac.compare_digest(raw, sign(user)):
        return user
    return None


def current_user(request: Request) -> sqlite3.Row:
    user = session_user(request)
    if not user:
        raise HTTPException(401, "Log in first")
    return user


def start_session(response: Response, user: sqlite3.Row) -> None:
    response.set_cookie(
        COOKIE, sign(user), httponly=True, samesite="strict", secure=COOKIE_SECURE,
        max_age=60 * 60 * 24 * 90,
    )


def account(user: sqlite3.Row) -> dict:
    return {"name": user["name"], "phone": user["phone"], "is_public": bool(user["is_public"])}


class PhoneIn(BaseModel):
    country: str = Field(default="1", max_length=8)
    phone: str = Field(min_length=1, max_length=32)


class Register(PhoneIn):
    name: str = Field(min_length=1, max_length=100)
    password: str = Field(min_length=1, max_length=200)
    is_public: bool = False


class Login(PhoneIn):
    password: str = Field(min_length=1, max_length=200)


class FindIn(PhoneIn):
    name: str = Field(min_length=1, max_length=100)


class AccountIn(BaseModel):
    is_public: bool


class PasswordChange(BaseModel):
    current: str = Field(min_length=1, max_length=200)
    new: str = Field(min_length=1, max_length=200)


class AccountDelete(BaseModel):
    password: str = Field(min_length=1, max_length=200)


@app.get("/api/me")
def me(request: Request):
    user = session_user(request)
    return {"user": account(user) if user else None}


@app.post("/api/register", status_code=201)
def register(body: Register, request: Request, response: Response):
    phone = normalize_phone(body.country, body.phone)
    name = check_full_name(body.name)
    check_password(body.password, name, phone)
    # Counted only once the form is valid, so fixing a weak password doesn't use up tries.
    # It still caps new accounts and "already has an account" probes per address.
    rate_limit(request, "register", 10, 3600)
    with db.tx() as conn:
        first = not conn.execute("SELECT 1 FROM users LIMIT 1").fetchone()
        try:
            cur = conn.execute(
                "INSERT INTO users (phone, name, password_hash, is_public, share_token) VALUES (?, ?, ?, ?, ?)",
                (phone, name, hash_password(body.password), int(body.is_public), secrets.token_urlsafe(18)),
            )
        except sqlite3.IntegrityError:
            raise HTTPException(409, "That phone number already has an account. Log in instead.")
        if first:
            db.adopt_legacy_data(conn, cur.lastrowid)
        user = conn.execute("SELECT * FROM users WHERE id = ?", (cur.lastrowid,)).fetchone()
    start_session(response, user)
    return {"user": account(user)}


@app.post("/api/login")
def login(body: Login, request: Request, response: Response):
    rate_limit(request, "login", 10, 300)
    phone = normalize_phone(body.country, body.phone)
    with db.read() as conn:
        user = conn.execute("SELECT * FROM users WHERE phone = ?", (phone,)).fetchone()
    ok = verify_password(body.password, user["password_hash"] if user else DUMMY_HASH)
    if not (user and ok):
        raise HTTPException(401, "Wrong phone number or password")
    start_session(response, user)
    return {"user": account(user)}


@app.post("/api/logout")
def logout(response: Response):
    response.delete_cookie(COOKIE)
    return {"ok": True}


@app.put("/api/account")
def update_account(body: AccountIn, user=Depends(current_user)):
    with db.tx() as conn:
        conn.execute("UPDATE users SET is_public = ? WHERE id = ?", (int(body.is_public), user["id"]))
        return {"user": account(conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone())}


def require_password(request: Request, user: sqlite3.Row, password: str) -> None:
    """Re-check the password before changing or deleting an account."""
    rate_limit(request, f"reauth:{user['id']}", 10, 300)
    if not verify_password(password, user["password_hash"]):
        raise HTTPException(403, "Your current password is wrong")


@app.put("/api/account/password")
def change_password(body: PasswordChange, request: Request, response: Response, user=Depends(current_user)):
    """Sessions are signed with the password hash, so this logs out every other device.
    This one gets a fresh cookie and stays logged in."""
    require_password(request, user, body.current)
    check_password(body.new, user["name"], user["phone"])
    if body.new == body.current:
        raise HTTPException(400, "That's the same as your current password")
    with db.tx() as conn:
        conn.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(body.new), user["id"]))
        updated = conn.execute("SELECT * FROM users WHERE id = ?", (user["id"],)).fetchone()
    start_session(response, updated)
    return {"ok": True}


@app.delete("/api/account")
def delete_account(body: AccountDelete, request: Request, response: Response, user=Depends(current_user)):
    """Delete the account and everything on its list. Can't be undone.

    The deletes are explicit rather than left to ON DELETE CASCADE, so they don't depend
    on how an older database's columns were added.
    """
    require_password(request, user, body.password)
    uid = user["id"]
    with db.tx() as conn:
        conn.execute("DELETE FROM links WHERE item_id IN (SELECT id FROM items WHERE user_id = ?)", (uid,))
        conn.execute("DELETE FROM rsvps WHERE item_id IN (SELECT id FROM items WHERE user_id = ?)", (uid,))
        conn.execute("DELETE FROM item_images WHERE item_id IN (SELECT id FROM items WHERE user_id = ?)", (uid,))
        conn.execute("DELETE FROM items WHERE user_id = ?", (uid,))
        conn.execute("DELETE FROM share_links WHERE category_id IN (SELECT id FROM categories WHERE user_id = ?)", (uid,))
        conn.execute("DELETE FROM categories WHERE user_id = ?", (uid,))
        conn.execute("DELETE FROM users WHERE id = ?", (uid,))
    response.delete_cookie(COOKIE)
    return {"ok": True}


@app.post("/api/find")
def find(body: FindIn, request: Request):
    """Locate a public list by phone number, confirmed by the owner's name.

    Private accounts, unknown numbers and wrong names all get the same answer, so
    this can't be used to learn whether a number has an account.
    """
    rate_limit(request, "find", 20, 600)
    phone = normalize_phone(body.country, body.phone)
    with db.read() as conn:
        user = conn.execute(
            "SELECT name, share_token FROM users WHERE phone = ? AND is_public = 1", (phone,)
        ).fetchone()
    if not user or not hmac.compare_digest(name_key(user["name"]), name_key(body.name)):
        raise HTTPException(404, "No public list matches that phone number and name.")
    return {"token": user["share_token"]}


# --- Models ----------------------------------------------------------------------

ListName = Literal["all", "want", "need"]


class LinkIn(BaseModel):
    url: str = Field(min_length=1, max_length=2000)
    label: str = Field(default="", max_length=100)
    price: Optional[float] = Field(default=None, ge=0)

    @field_validator("url")
    @classmethod
    def http_only(cls, v: str) -> str:
        v = v.strip()
        if not v.lower().startswith(("http://", "https://")):
            v = "https://" + v
        return v


class ItemFields(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=5000)
    price: Optional[float] = Field(default=None, ge=0)
    links: list[LinkIn] = Field(default_factory=list, max_length=20)
    category_id: Optional[int] = None


class CategoryIn(BaseModel):
    name: str = Field(min_length=1, max_length=40)
    color: str = Field(pattern=r"^#[0-9a-fA-F]{6}$")


class ItemCreate(ItemFields):
    list: ListName = "all"
    position: int = Field(ge=0)


class Placement(BaseModel):
    list: ListName
    position: int = Field(ge=0)


class StatusChange(BaseModel):
    status: Literal["purchased", "removed"]


class SettingsIn(BaseModel):
    budget: Optional[float] = Field(default=None, ge=0)
    curve: Optional[Literal["linear", "exponential"]] = None


class SplitIn(BaseModel):
    enabled: bool
    # Turning split on: every active item's id -> 'want' or 'need'. Relative order is kept.
    tags: dict[int, Literal["want", "need"]] = Field(default_factory=dict)
    # Turning split off: the merged order of every active item's id (guided merge or interleave).
    order: list[int] = Field(default_factory=list)


# --- Serialization ---------------------------------------------------------------


def item_rows(conn, user_id: int, where: str, params=()) -> list[dict]:
    items = [dict(r) for r in conn.execute(f"SELECT * FROM items WHERE user_id = ? AND {where}", (user_id, *params))]
    if not items:
        return []
    ids = [i["id"] for i in items]
    marks = ",".join("?" * len(ids))
    links: dict[int, list] = {i: [] for i in ids}
    for r in conn.execute(f"SELECT * FROM links WHERE item_id IN ({marks}) ORDER BY id", ids):
        links[r["item_id"]].append({"url": r["url"], "label": r["label"], "price": r["price"]})
    # Only whether someone RSVP'd: the buyer's name never goes out with the list.
    pending = {r["item_id"] for r in conn.execute(f"SELECT item_id FROM rsvps WHERE item_id IN ({marks})", ids)}
    images = {r["item_id"]: r["version"] for r in conn.execute(
        f"SELECT item_id, version FROM item_images WHERE item_id IN ({marks})", ids
    )}
    for item in items:
        item["links"] = links[item["id"]]
        item["pending"] = item["id"] in pending
        # The owner's URL. Share payloads swap in a URL that goes through the share token.
        item["image_version"] = images.get(item["id"])
        item["image_url"] = f"/api/items/{item['id']}/image?v={item['image_version']}" if item["image_version"] else None
        link_prices = [l["price"] for l in item["links"] if l["price"] is not None]
        item["best_link_price"] = min(link_prices) if link_prices else None
        item["effective_price"] = item["price"] if item["price"] is not None else item["best_link_price"]
    return items


def active_lists(conn, user_id: int) -> dict[str, list[dict]]:
    items = item_rows(conn, user_id, "status = 'active' ORDER BY list, rank, id")
    out: dict[str, list[dict]] = {"all": [], "want": [], "need": []}
    for item in items:
        out[item["list"]].append(item)
    return out


def get_item(conn, user_id: int, item_id: int) -> dict:
    rows = item_rows(conn, user_id, "id = ?", (item_id,))
    if not rows:
        raise HTTPException(404, "No such item")
    return rows[0]


def is_split(conn, user_id: int) -> bool:
    return bool(conn.execute("SELECT split FROM users WHERE id = ?", (user_id,)).fetchone()["split"])


def check_list(conn, user_id: int, list_name: str) -> None:
    split = is_split(conn, user_id)
    if split and list_name == "all":
        raise HTTPException(400, "Pick 'want' or 'need': the list is split")
    if not split and list_name != "all":
        raise HTTPException(400, "The list is not split: use 'all'")


def save_links(conn, item_id: int, links: list[LinkIn]) -> None:
    conn.execute("DELETE FROM links WHERE item_id = ?", (item_id,))
    for link in links:
        conn.execute(
            "INSERT INTO links (item_id, url, label, price) VALUES (?, ?, ?, ?)",
            (item_id, link.url, link.label.strip(), link.price),
        )


# --- Owner API -------------------------------------------------------------------
# Every route acts on the logged-in account's own list. Every query that takes an id
# from the request also filters by user_id, so one account can't touch another's rows.


def state_for(conn, user_id: int) -> dict:
    u = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
    return {
        "split": bool(u["split"]),
        "budget": u["budget"],
        "curve": u["curve"],
        "share_token": u["share_token"],
        "categories": categories(conn, user_id),
        "category_links": {
            r["category_id"]: r["token"]
            for r in conn.execute(
                "SELECT s.category_id, s.token FROM share_links s JOIN categories c ON c.id = s.category_id "
                "WHERE c.user_id = ?", (user_id,),
            )
        },
        "lists": active_lists(conn, user_id),
    }


def state(user_id: int) -> dict:
    with db.read() as conn:
        return state_for(conn, user_id)


@app.get("/api/state")
def get_state(user=Depends(current_user)):
    return state(user["id"])


# --- Categories ------------------------------------------------------------------


def categories(conn, user_id: int) -> list[dict]:
    return [dict(r) for r in conn.execute(
        "SELECT id, name, color FROM categories WHERE user_id = ? ORDER BY name COLLATE NOCASE", (user_id,)
    )]


def check_category(conn, user_id: int, category_id: Optional[int]) -> Optional[int]:
    if category_id is not None and not conn.execute(
        "SELECT 1 FROM categories WHERE id = ? AND user_id = ?", (category_id, user_id)
    ).fetchone():
        raise HTTPException(400, "That category doesn't exist")
    return category_id


def save_category(conn, user_id: int, body: CategoryIn, category_id: Optional[int] = None) -> dict:
    name = " ".join(body.name.split())
    try:
        if category_id is None:
            cur = conn.execute(
                "INSERT INTO categories (user_id, name, color) VALUES (?, ?, ?)", (user_id, name, body.color)
            )
            category_id = cur.lastrowid
        else:
            cur = conn.execute(
                "UPDATE categories SET name = ?, color = ? WHERE id = ? AND user_id = ?",
                (name, body.color, category_id, user_id),
            )
            if not cur.rowcount:
                raise HTTPException(404, "No such category")
    except sqlite3.IntegrityError:
        raise HTTPException(409, f"There's already a category called {name}")
    return dict(conn.execute("SELECT id, name, color FROM categories WHERE id = ?", (category_id,)).fetchone())


@app.post("/api/categories", status_code=201)
def create_category(body: CategoryIn, user=Depends(current_user)):
    with db.tx() as conn:
        return save_category(conn, user["id"], body)


@app.put("/api/categories/{category_id}")
def update_category(category_id: int, body: CategoryIn, user=Depends(current_user)):
    with db.tx() as conn:
        return save_category(conn, user["id"], body, category_id)


@app.delete("/api/categories/{category_id}", status_code=204)
def delete_category(category_id: int, user=Depends(current_user)):
    """Items in it become uncategorized (ON DELETE SET NULL); nothing else changes."""
    with db.tx() as conn:
        conn.execute("DELETE FROM categories WHERE id = ? AND user_id = ?", (category_id, user["id"]))


@app.get("/api/history")
def history(user=Depends(current_user)):
    with db.read() as conn:
        return item_rows(conn, user["id"], "status != 'active' ORDER BY closed_at DESC, id DESC")


@app.post("/api/items", status_code=201)
def create_item(body: ItemCreate, user=Depends(current_user)):
    uid = user["id"]
    with db.tx() as conn:
        check_list(conn, uid, body.list)
        cur = conn.execute(
            "INSERT INTO items (user_id, title, description, price, list, category_id) VALUES (?, ?, ?, ?, ?, ?)",
            (uid, body.title.strip(), body.description.strip(), body.price, body.list,
             check_category(conn, uid, body.category_id)),
        )
        item_id = cur.lastrowid
        save_links(conn, item_id, body.links)
        db.place(conn, uid, item_id, body.list, body.position)
        return get_item(conn, uid, item_id)


@app.put("/api/items/{item_id}")
def update_item(item_id: int, body: ItemFields, user=Depends(current_user)):
    uid = user["id"]
    with db.tx() as conn:
        get_item(conn, uid, item_id)
        conn.execute(
            "UPDATE items SET title = ?, description = ?, price = ?, category_id = ? WHERE id = ? AND user_id = ?",
            (body.title.strip(), body.description.strip(), body.price,
             check_category(conn, uid, body.category_id), item_id, uid),
        )
        save_links(conn, item_id, body.links)
        return get_item(conn, uid, item_id)


@app.post("/api/items/{item_id}/place")
def place_item(item_id: int, body: Placement, user=Depends(current_user)):
    """Re-rank, move between want/need, or restore from history: all end in a placement."""
    uid = user["id"]
    with db.tx() as conn:
        item = get_item(conn, uid, item_id)
        check_list(conn, uid, body.list)
        if item["status"] != "active":
            # Back on the list from history: it starts fresh, so anyone can RSVP it again.
            conn.execute("DELETE FROM rsvps WHERE item_id = ?", (item_id,))
        conn.execute("UPDATE items SET status = 'active', closed_at = NULL WHERE id = ? AND user_id = ?", (item_id, uid))
        db.place(conn, uid, item_id, body.list, body.position)
        return get_item(conn, uid, item_id)


@app.post("/api/items/{item_id}/status")
def change_status(item_id: int, body: StatusChange, user=Depends(current_user)):
    uid = user["id"]
    with db.tx() as conn:
        item = get_item(conn, uid, item_id)
        conn.execute(
            "UPDATE items SET status = ?, rank = NULL, closed_at = datetime('now') WHERE id = ? AND user_id = ?",
            (body.status, item_id, uid),
        )
        db.close_gap(conn, uid, item["list"])
        return get_item(conn, uid, item_id)


@app.delete("/api/items/{item_id}", status_code=204)
def delete_item(item_id: int, user=Depends(current_user)):
    uid = user["id"]
    with db.tx() as conn:
        item = get_item(conn, uid, item_id)
        conn.execute("DELETE FROM rsvps WHERE item_id = ?", (item_id,))
        conn.execute("DELETE FROM item_images WHERE item_id = ?", (item_id,))
        conn.execute("DELETE FROM items WHERE id = ? AND user_id = ?", (item_id, uid))
        db.close_gap(conn, uid, item["list"])


@app.get("/api/items/{item_id}/buyer")
def item_buyer(item_id: int, user=Depends(current_user)):
    """Who RSVP'd. Kept out of /api/state so the name only shows when the owner asks."""
    with db.read() as conn:
        get_item(conn, user["id"], item_id)
        row = conn.execute("SELECT name, created_at FROM rsvps WHERE item_id = ?", (item_id,)).fetchone()
    if not row:
        raise HTTPException(404, "Nobody has RSVP'd for this")
    return {"name": row["name"], "created_at": row["created_at"]}


# --- Item pictures -----------------------------------------------------------------
# One per item. The browser shrinks big photos before sending; the server only checks the
# size and that the bytes really are PNG, JPEG, GIF or WebP (never SVG, which can carry
# script). The upload body is the raw image, so no multipart parser is needed.

MAX_IMAGE_BYTES = 5 * 1024 * 1024


def sniff_image(data: bytes) -> Optional[str]:
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if data.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return "image/webp"
    return None


async def read_image_body(request: Request) -> tuple[bytes, str]:
    if int(request.headers.get("content-length") or 0) > MAX_IMAGE_BYTES:
        raise HTTPException(413, "That picture is too big (5 MB at most)")
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > MAX_IMAGE_BYTES:
            raise HTTPException(413, "That picture is too big (5 MB at most)")
    mime = sniff_image(bytes(data))
    if not mime:
        raise HTTPException(415, "Use a PNG, JPEG, GIF or WebP picture")
    return bytes(data), mime


def image_response(conn, item_id: int) -> Response:
    row = conn.execute("SELECT mime, data FROM item_images WHERE item_id = ?", (item_id,)).fetchone()
    if not row:
        raise HTTPException(404, "No picture")
    return Response(
        content=row["data"],
        media_type=row["mime"],
        headers={
            # URLs carry ?v=<version>, so a new upload gets a new URL.
            "Cache-Control": "private, max-age=86400",
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "default-src 'none'; sandbox",
        },
    )


@app.put("/api/items/{item_id}/image")
async def put_item_image(item_id: int, request: Request, user=Depends(current_user)):
    data, mime = await read_image_body(request)
    with db.tx() as conn:
        get_item(conn, user["id"], item_id)
        conn.execute(
            "INSERT INTO item_images (item_id, mime, data, version) VALUES (?, ?, ?, ?) "
            "ON CONFLICT (item_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, version = excluded.version",
            (item_id, mime, data, secrets.token_hex(6)),
        )
        return get_item(conn, user["id"], item_id)


@app.delete("/api/items/{item_id}/image")
def delete_item_image(item_id: int, user=Depends(current_user)):
    with db.tx() as conn:
        get_item(conn, user["id"], item_id)
        conn.execute("DELETE FROM item_images WHERE item_id = ?", (item_id,))
        return get_item(conn, user["id"], item_id)


@app.get("/api/items/{item_id}/image")
def get_item_image(item_id: int, user=Depends(current_user)):
    with db.read() as conn:
        get_item(conn, user["id"], item_id)
        return image_response(conn, item_id)


@app.put("/api/settings")
def update_settings(body: SettingsIn, user=Depends(current_user)):
    with db.tx() as conn:
        if "budget" in body.model_fields_set:
            conn.execute("UPDATE users SET budget = ? WHERE id = ?", (body.budget, user["id"]))
        if body.curve:
            conn.execute("UPDATE users SET curve = ? WHERE id = ?", (body.curve, user["id"]))
        return state_for(conn, user["id"])


@app.post("/api/split")
def set_split(body: SplitIn, user=Depends(current_user)):
    uid = user["id"]
    with db.tx() as conn:
        split = is_split(conn, uid)
        if body.enabled == split:
            raise HTTPException(400, "Already " + ("split" if split else "merged"))
        if body.enabled:
            ids = db.ordered_ids(conn, uid, "all")
            if set(body.tags) != set(ids):
                raise HTTPException(400, "Tag every item as want or need")
            for name in ("want", "need"):
                db.write_ranks(conn, name, [i for i in ids if body.tags[i] == name])
        else:
            ids = db.ordered_ids(conn, uid, "want") + db.ordered_ids(conn, uid, "need")
            if sorted(body.order) != sorted(ids):
                raise HTTPException(400, "The merged order must contain every item once")
            db.write_ranks(conn, "all", body.order)
        conn.execute("UPDATE users SET split = ? WHERE id = ?", (int(body.enabled), uid))
        return state_for(conn, uid)


@app.post("/api/share/rotate")
def rotate_share(user=Depends(current_user)):
    with db.tx() as conn:
        conn.execute("UPDATE users SET share_token = ? WHERE id = ?", (secrets.token_urlsafe(18), user["id"]))
        return state_for(conn, user["id"])


@app.post("/api/categories/{category_id}/share")
def share_category(category_id: int, user=Depends(current_user)):
    """Make a share link for one category, or replace its link (the old one stops working)."""
    with db.tx() as conn:
        check_category(conn, user["id"], category_id)
        conn.execute(
            "INSERT INTO share_links (token, category_id) VALUES (?, ?) "
            "ON CONFLICT (category_id) DO UPDATE SET token = excluded.token, created_at = datetime('now')",
            (secrets.token_urlsafe(18), category_id),
        )
        return state_for(conn, user["id"])


@app.delete("/api/categories/{category_id}/share")
def unshare_category(category_id: int, user=Depends(current_user)):
    with db.tx() as conn:
        conn.execute(
            "DELETE FROM share_links WHERE category_id IN (SELECT id FROM categories WHERE id = ? AND user_id = ?)",
            (category_id, user["id"]),
        )
        return state_for(conn, user["id"])


# --- Public share view -----------------------------------------------------------

PUBLIC_FIELDS = (
    "id", "title", "description", "list", "rank", "links", "effective_price", "created_at", "category_id", "pending",
)


def public(item: dict, token: str, **override) -> dict:
    # The picture goes through the share token, which checks the item is visible through it.
    v = item["image_version"]
    image_url = f"/api/share/{token}/items/{item['id']}/image?v={v}" if v else None
    return {**{f: item[f] for f in PUBLIC_FIELDS}, "image_url": image_url, **override}


def share_scope(conn, token: str) -> dict:
    """What a share token opens: {user_id, split, cat}, where cat is None for the full list."""
    owner = conn.execute("SELECT id, split FROM users WHERE share_token = ?", (token,)).fetchone()
    if owner:
        return {"user_id": owner["id"], "split": bool(owner["split"]), "cat": None}
    row = conn.execute(
        "SELECT c.id, c.name, c.color, c.user_id, u.split FROM share_links s "
        "JOIN categories c ON c.id = s.category_id JOIN users u ON u.id = c.user_id "
        "WHERE s.token = ?",
        (token,),
    ).fetchone()
    if not row:
        raise HTTPException(404, "This share link doesn't exist")
    return {
        "user_id": row["user_id"],
        "split": bool(row["split"]),
        "cat": {"id": row["id"], "name": row["name"], "color": row["color"]},
    }


@app.get("/api/share/{token}")
def share(token: str):
    with db.read() as conn:
        scope = share_scope(conn, token)
        lists = active_lists(conn, scope["user_id"])
        cat = scope["cat"]
        if cat is None:
            return {
                "split": scope["split"],
                "scope": None,
                "categories": categories(conn, scope["user_id"]),
                "lists": {k: [public(i, token) for i in v] for k, v in lists.items()},
            }
        # Only this category's items leave the server, ranked 0..n within each list, so
        # neither other items nor the gaps they'd leave in the overall ranks can be seen.
        return {
            "split": scope["split"],
            "scope": cat,
            "categories": [cat],
            "lists": {
                k: [public(i, token, rank=r) for r, i in enumerate(x for x in v if x["category_id"] == cat["id"])]
                for k, v in lists.items()
            },
        }


class RsvpIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)


class RsvpCancel(BaseModel):
    key: str = Field(min_length=1, max_length=100)


def shared_item(conn, token: str, item_id: int) -> dict:
    """An active item this token lets a visitor see; anything else is 404 (same text)."""
    scope = share_scope(conn, token)
    rows = item_rows(conn, scope["user_id"], "id = ? AND status = 'active'", (item_id,))
    if not rows or (scope["cat"] and rows[0]["category_id"] != scope["cat"]["id"]):
        raise HTTPException(404, "That item isn't on this list")
    return rows[0]


def rsvp_key_hash(key: str) -> str:
    return hashlib.sha256(key.encode()).hexdigest()


@app.post("/api/share/{token}/items/{item_id}/rsvp", status_code=201)
def rsvp(token: str, item_id: int, body: RsvpIn, request: Request):
    """A visitor says they'll get this. No account: a name, and a key to take it back."""
    name = clean_name(body.name)
    if not name:
        raise HTTPException(400, "Enter your name")
    rate_limit(request, "rsvp", 20, 600)
    key = secrets.token_urlsafe(24)
    with db.tx() as conn:
        shared_item(conn, token, item_id)
        try:
            conn.execute(
                "INSERT INTO rsvps (item_id, name, key_hash) VALUES (?, ?, ?)", (item_id, name, rsvp_key_hash(key))
            )
        except sqlite3.IntegrityError:
            raise HTTPException(409, "Someone has already RSVP'd for this")
    return {"key": key}


@app.delete("/api/share/{token}/items/{item_id}/rsvp")
def cancel_rsvp(token: str, item_id: int, body: RsvpCancel, request: Request):
    """Take an RSVP back. Only with the key handed out when it was made."""
    rate_limit(request, "rsvp-cancel", 30, 600)
    with db.tx() as conn:
        shared_item(conn, token, item_id)
        row = conn.execute("SELECT key_hash FROM rsvps WHERE item_id = ?", (item_id,)).fetchone()
        if not row or not hmac.compare_digest(row["key_hash"], rsvp_key_hash(body.key)):
            raise HTTPException(403, "That RSVP isn't yours to cancel")
        conn.execute("DELETE FROM rsvps WHERE item_id = ?", (item_id,))
    return {"ok": True}


@app.get("/api/share/{token}/items/{item_id}/image")
def shared_item_image(token: str, item_id: int):
    """An item's picture, only while the item is active and visible through this token."""
    with db.read() as conn:
        shared_item(conn, token, item_id)
        return image_response(conn, item_id)


# --- Static frontend -------------------------------------------------------------


@app.get("/login")
def login_page():
    """The log-in form is the home page; this just catches people typing /login."""
    return RedirectResponse("/", status_code=307)


@app.get("/s/{token}")
def share_page(token: str):
    return FileResponse(STATIC / "share.html")


@app.get("/healthz")
def healthz():
    return {"ok": True}


app.mount("/", StaticFiles(directory=STATIC, html=True), name="static")
