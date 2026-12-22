"""Moneyline: a ranked wishlist. FastAPI backend serving a JSON API and the static frontend."""

import hashlib
import hmac
import logging
import os
import secrets
import sqlite3
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal, Optional

from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, field_validator

from . import db

log = logging.getLogger("moneyline")
STATIC = Path(__file__).parent / "static"
OWNER_PASSWORD = os.environ.get("OWNER_PASSWORD", "")
COOKIE = "ml_session"
# Set COOKIE_SECURE=1 when served over HTTPS (e.g. behind the Cloudflare tunnel).
COOKIE_SECURE = os.environ.get("COOKIE_SECURE", "0") == "1"



@asynccontextmanager
async def lifespan(_app: FastAPI):
    db.init()
    if not OWNER_PASSWORD:
        log.warning("OWNER_PASSWORD is not set: the owner view is open to anyone who can reach it.")
    yield


app = FastAPI(title="Moneyline", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


@app.middleware("http")
async def no_stale_assets(request: Request, call_next):
    # Revalidate every file on each load (cheap: ETag -> 304), so a rebuild shows up
    # right away instead of the browser serving a heuristically cached old copy.
    response = await call_next(request)
    response.headers.setdefault("Cache-Control", "no-cache")
    return response


# --- Auth ------------------------------------------------------------------------


def session_value() -> str:
    with db.read() as conn:
        secret = db.get_setting(conn, "session_secret")
    # Changing OWNER_PASSWORD invalidates existing sessions.
    return hmac.new(secret.encode(), b"owner:" + OWNER_PASSWORD.encode(), hashlib.sha256).hexdigest()


def is_owner(request: Request) -> bool:
    if not OWNER_PASSWORD:
        return True
    cookie = request.cookies.get(COOKIE, "")
    return bool(cookie) and hmac.compare_digest(cookie, session_value())


def require_owner(request: Request) -> None:
    if not is_owner(request):
        raise HTTPException(401, "Log in first")


class Login(BaseModel):
    password: str


@app.get("/api/me")
def me(request: Request):
    return {"owner": is_owner(request), "auth_required": bool(OWNER_PASSWORD)}


@app.post("/api/login")
def login(body: Login, response: Response):
    if not OWNER_PASSWORD or not secrets.compare_digest(body.password, OWNER_PASSWORD):
        raise HTTPException(401, "Wrong password")
    response.set_cookie(
        COOKIE, session_value(), httponly=True, samesite="strict", secure=COOKIE_SECURE,
        max_age=60 * 60 * 24 * 90,
    )
    return {"ok": True}


@app.post("/api/logout")
def logout(response: Response):
    response.delete_cookie(COOKIE)
    return {"ok": True}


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


def item_rows(conn, where: str, params=()) -> list[dict]:
    items = [dict(r) for r in conn.execute(f"SELECT * FROM items WHERE {where}", params)]
    if not items:
        return []
    ids = [i["id"] for i in items]
    marks = ",".join("?" * len(ids))
    links: dict[int, list] = {i: [] for i in ids}
    for r in conn.execute(f"SELECT * FROM links WHERE item_id IN ({marks}) ORDER BY id", ids):
        links[r["item_id"]].append({"url": r["url"], "label": r["label"], "price": r["price"]})
    for item in items:
        item["links"] = links[item["id"]]
        link_prices = [l["price"] for l in item["links"] if l["price"] is not None]
        item["best_link_price"] = min(link_prices) if link_prices else None
        item["effective_price"] = item["price"] if item["price"] is not None else item["best_link_price"]
    return items


def active_lists(conn) -> dict[str, list[dict]]:
    items = item_rows(conn, "status = 'active' ORDER BY list, rank, id")
    out: dict[str, list[dict]] = {"all": [], "want": [], "need": []}
    for item in items:
        out[item["list"]].append(item)
    return out


def get_item(conn, item_id: int) -> dict:
    rows = item_rows(conn, "id = ?", (item_id,))
    if not rows:
        raise HTTPException(404, "No such item")
    return rows[0]


def check_list(conn, list_name: str) -> None:
    split = db.get_setting(conn, "split") == "1"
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

owner = [Depends(require_owner)]


@app.get("/api/state", dependencies=owner)
def state():
    with db.read() as conn:
        return {
            "split": db.get_setting(conn, "split") == "1",
            "budget": float(b) if (b := db.get_setting(conn, "budget")) else None,
            "curve": db.get_setting(conn, "curve"),
            "share_token": db.get_setting(conn, "share_token"),
            "categories": categories(conn),
            "lists": active_lists(conn),
        }


# --- Categories ------------------------------------------------------------------


def categories(conn) -> list[dict]:
    return [dict(r) for r in conn.execute("SELECT id, name, color FROM categories ORDER BY name COLLATE NOCASE")]


def check_category(conn, category_id: Optional[int]) -> Optional[int]:
    if category_id is not None and not conn.execute(
        "SELECT 1 FROM categories WHERE id = ?", (category_id,)
    ).fetchone():
        raise HTTPException(400, "That category doesn't exist")
    return category_id


def save_category(conn, body: CategoryIn, category_id: Optional[int] = None) -> dict:
    name = " ".join(body.name.split())
    try:
        if category_id is None:
            cur = conn.execute("INSERT INTO categories (name, color) VALUES (?, ?)", (name, body.color))
            category_id = cur.lastrowid
        else:
            cur = conn.execute(
                "UPDATE categories SET name = ?, color = ? WHERE id = ?", (name, body.color, category_id)
            )
            if not cur.rowcount:
                raise HTTPException(404, "No such category")
    except sqlite3.IntegrityError:
        raise HTTPException(409, f"There's already a category called {name}")
    return dict(conn.execute("SELECT id, name, color FROM categories WHERE id = ?", (category_id,)).fetchone())


@app.post("/api/categories", dependencies=owner, status_code=201)
def create_category(body: CategoryIn):
    with db.tx() as conn:
        return save_category(conn, body)


@app.put("/api/categories/{category_id}", dependencies=owner)
def update_category(category_id: int, body: CategoryIn):
    with db.tx() as conn:
        return save_category(conn, body, category_id)


@app.delete("/api/categories/{category_id}", dependencies=owner, status_code=204)
def delete_category(category_id: int):
    """Items in it become uncategorized (ON DELETE SET NULL); nothing else changes."""
    with db.tx() as conn:
        conn.execute("DELETE FROM categories WHERE id = ?", (category_id,))


@app.get("/api/history", dependencies=owner)
def history():
    with db.read() as conn:
        return item_rows(conn, "status != 'active' ORDER BY closed_at DESC, id DESC")


@app.post("/api/items", dependencies=owner, status_code=201)
def create_item(body: ItemCreate):
    with db.tx() as conn:
        check_list(conn, body.list)
        cur = conn.execute(
            "INSERT INTO items (title, description, price, list, category_id) VALUES (?, ?, ?, ?, ?)",
            (body.title.strip(), body.description.strip(), body.price, body.list, check_category(conn, body.category_id)),
        )
        item_id = cur.lastrowid
        save_links(conn, item_id, body.links)
        db.place(conn, item_id, body.list, body.position)
        return get_item(conn, item_id)


@app.put("/api/items/{item_id}", dependencies=owner)
def update_item(item_id: int, body: ItemFields):
    with db.tx() as conn:
        get_item(conn, item_id)
        conn.execute(
            "UPDATE items SET title = ?, description = ?, price = ?, category_id = ? WHERE id = ?",
            (body.title.strip(), body.description.strip(), body.price, check_category(conn, body.category_id), item_id),
        )
        save_links(conn, item_id, body.links)
        return get_item(conn, item_id)


@app.post("/api/items/{item_id}/place", dependencies=owner)
def place_item(item_id: int, body: Placement):
    """Re-rank, move between want/need, or restore from history: all end in a placement."""
    with db.tx() as conn:
        get_item(conn, item_id)
        check_list(conn, body.list)
        conn.execute("UPDATE items SET status = 'active', closed_at = NULL WHERE id = ?", (item_id,))
        db.place(conn, item_id, body.list, body.position)
        return get_item(conn, item_id)


@app.post("/api/items/{item_id}/status", dependencies=owner)
def change_status(item_id: int, body: StatusChange):
    with db.tx() as conn:
        item = get_item(conn, item_id)
        conn.execute(
            "UPDATE items SET status = ?, rank = NULL, closed_at = datetime('now') WHERE id = ?",
            (body.status, item_id),
        )
        db.close_gap(conn, item["list"])
        return get_item(conn, item_id)


@app.delete("/api/items/{item_id}", dependencies=owner, status_code=204)
def delete_item(item_id: int):
    with db.tx() as conn:
        item = get_item(conn, item_id)
        conn.execute("DELETE FROM items WHERE id = ?", (item_id,))
        db.close_gap(conn, item["list"])


@app.put("/api/settings", dependencies=owner)
def update_settings(body: SettingsIn):
    with db.tx() as conn:
        if "budget" in body.model_fields_set:
            db.set_setting(conn, "budget", "" if body.budget is None else str(body.budget))
        if body.curve:
            db.set_setting(conn, "curve", body.curve)
    return state()


@app.post("/api/split", dependencies=owner)
def set_split(body: SplitIn):
    with db.tx() as conn:
        split = db.get_setting(conn, "split") == "1"
        if body.enabled == split:
            raise HTTPException(400, "Already " + ("split" if split else "merged"))
        if body.enabled:
            ids = db.ordered_ids(conn, "all")
            if set(body.tags) != set(ids):
                raise HTTPException(400, "Tag every item as want or need")
            for name in ("want", "need"):
                db.write_ranks(conn, name, [i for i in ids if body.tags[i] == name])
        else:
            ids = db.ordered_ids(conn, "want") + db.ordered_ids(conn, "need")
            if sorted(body.order) != sorted(ids):
                raise HTTPException(400, "The merged order must contain every item once")
            db.write_ranks(conn, "all", body.order)
        db.set_setting(conn, "split", "1" if body.enabled else "0")
    return state()


@app.post("/api/share/rotate", dependencies=owner)
def rotate_share():
    with db.tx() as conn:
        db.set_setting(conn, "share_token", secrets.token_urlsafe(18))
    return state()


# --- Public share view -----------------------------------------------------------

PUBLIC_FIELDS = ("id", "title", "description", "list", "rank", "links", "effective_price", "created_at", "category_id")


@app.get("/api/share/{token}")
def share(token: str):
    with db.read() as conn:
        if not secrets.compare_digest(token, db.get_setting(conn, "share_token")):
            raise HTTPException(404, "This share link doesn't exist")
        lists = active_lists(conn)
        return {
            "split": db.get_setting(conn, "split") == "1",
            "categories": categories(conn),
            "lists": {k: [{f: i[f] for f in PUBLIC_FIELDS} for i in v] for k, v in lists.items()},
        }


# --- Static frontend -------------------------------------------------------------


@app.get("/s/{token}")
def share_page(token: str):
    return FileResponse(STATIC / "share.html")


@app.get("/healthz")
def healthz():
    return {"ok": True}


app.mount("/", StaticFiles(directory=STATIC, html=True), name="static")
