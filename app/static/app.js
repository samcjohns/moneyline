// Moneyline owner app: list, binary-search insertion, stats, history, settings.

import {
  $, $$, esc, money, daysSince, api, toast, penny, priceHtml, linksHtml, rankBadge, firstLine, ageBadge,
  pathHtml, drawPaths, keepPathsDrawn, budgetField, openDetail, onCardOpen, pendingTag, confirmSmall, thumbHtml,
  isPhone, forScreen, filterButtonHtml, wireFilterButton, showFilterCount,
  CATEGORY_COLORS, categoryOf, categoryTag, categoryFilter, scopeToCategory, scopeName,
} from "./common.js";

const view = $("#view");
let me = null;      // { user: { name, phone, is_public } | null }
let S = null;       // /api/state
let history = null; // /api/history, loaded lazily
let tab = "list";

const LIST_NAMES = { all: "Wishlist", need: "Needs", want: "Wants" };
const activeListNames = () => (S.split ? ["need", "want"] : ["all"]);

// =====================================================================================
// Boot & routing
// =====================================================================================

$("#mascot").innerHTML = penny();

async function boot() {
  me = await api("/api/me");
  if (!me.user) return renderHome();
  $(".tabs").classList.remove("hidden");
  await refresh();
  route();
}

window.addEventListener("hashchange", route);
$$(".tab[data-tab]").forEach((b) => b.addEventListener("click", () => (location.hash = b.dataset.tab)));

// The ME box: a dropdown with just "Log out". Outside clicks and Escape close it (closeMenus).
$("#me-btn").addEventListener("click", () => {
  const pop = $("#me-pop");
  const open = pop.classList.contains("hidden");
  closeMenus();
  pop.classList.toggle("hidden", !open);
  $("#me-btn").setAttribute("aria-expanded", String(open));
  if (open) $("#me-logout").focus();
});
$("#me-logout").addEventListener("click", logout);

async function logout() {
  await api("/api/logout", { method: "POST" });
  location.hash = "";
  location.reload();
}

function route() {
  if (!S) return;
  const t = location.hash.slice(1);
  tab = ["list", "stats", "history", "settings"].includes(t) ? t : "list";
  $$(".tab[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
  render();
}

async function refresh() {
  S = await api("/api/state");
}

async function render() {
  view.onclick = null;
  if (tab === "list") renderList();
  else if (tab === "stats") {
    history = await api("/api/history");
    renderStats();
  }
  else if (tab === "history") {
    history = await api("/api/history");
    renderHistory();
  } else renderSettings();
}

/** Run an API mutation, report errors, then refresh state and re-render. */
async function act(fn, okMsg) {
  try {
    const r = await fn();
    if (r && r.lists) S = r;
    else await refresh();
    if (okMsg) toast(okMsg);
    render();
    return true;
  } catch (e) {
    if (e.status === 401) return location.reload();
    toast(e.message, true);
    return false;
  }
}

function flipMascot() {
  const p = $("#mascot .penny");
  p.classList.remove("spin");
  void p.offsetWidth;
  p.classList.add("spin");
}

// =====================================================================================
// Home (logged out): log in, find someone's list, or sign up
// =====================================================================================

const PUBLIC_INFO = "Public: anyone who knows your phone number and full name can find your list "
  + "from the home page. Private: your list can't be found at all; only people you send a share link "
  + "to can see it. You can change this later in Settings.";

/** Country code + 10-digit number. The server normalizes and checks it. */
const phoneField = (id, label, { autocomplete = "tel-national" } = {}) => `
  <div class="field">
    <label for="${id}">${label}</label>
    <div class="phone-input">
      <span class="plus" aria-hidden="true">+</span>
      <input name="country" value="1" inputmode="numeric" maxlength="3" pattern="[0-9]{1,3}" required
        aria-label="Country code" title="Country code" autocomplete="tel-country-code">
      <input id="${id}" name="phone" type="tel" placeholder="555 123 4567" required autocomplete="${autocomplete}">
    </div>
  </div>`;

const infoTip = (id, text) => `
  <span class="info">
    <button type="button" class="info-btn" aria-label="What does this mean?" aria-describedby="${id}">i</button>
    <span class="info-tip" role="tooltip" id="${id}">${esc(text)}</span>
  </span>`;

function renderHome(mode = "home") {
  if (mode === "signup") {
    view.innerHTML = `
      <form class="panel login signup" id="signup">
        ${penny("big")}
        <h2>Make your list</h2>
        <p class="muted wide-only">One account, one ranked wishlist.</p>
        <div class="field"><label for="su-name">Full name</label>
          <input id="su-name" name="name" autocomplete="name" placeholder="First Last" maxlength="100" required></div>
        ${phoneField("su-phone", "Phone number", { autocomplete: "username" })}
        <div class="field"><label for="su-pw">Password</label>
          <input id="su-pw" type="password" name="password" autocomplete="new-password" minlength="10" maxlength="128" required>
          <p class="hint">10+ characters with at least 3 of: lowercase, uppercase, numbers, symbols. Or a passphrase of 16+ characters.
            Not your name or phone number.</p></div>
        <div class="field"><label for="su-pw2">Password again</label>
          <input id="su-pw2" type="password" name="password2" autocomplete="new-password" required></div>
        <div class="check-row">
          <label class="check"><input type="checkbox" name="is_public"> Public list</label>
          ${infoTip("su-public-tip", PUBLIC_INFO)}
        </div>
        <button class="btn gold" type="submit">Create account</button>
        <p class="muted">Already have one? <a href="#" id="to-home">Log in</a></p>
      </form>`;
    $("#to-home").addEventListener("click", (e) => { e.preventDefault(); renderHome(); });
    $("#su-name").focus();
    $("#signup").addEventListener("submit", (e) => {
      e.preventDefault();
      const f = e.target;
      if (f.password.value !== f.password2.value) return toast("The passwords don't match", true);
      authSubmit(f, "/api/register", {
        name: f.name.value, country: f.country.value, phone: f.phone.value,
        password: f.password.value, is_public: f.is_public.checked,
      });
    });
    return;
  }

  view.innerHTML = `
    <div class="home">
      <div class="home-hero wide-only">
        ${penny("big")}
        <h1>A wishlist in order.</h1>
        <p class="muted">#1 is the thing they want most.</p>
      </div>
      <div class="columns split">
        <form class="panel" id="login">
          <div class="panel-head"><h2>Log in</h2></div>
          ${phoneField("li-phone", "Phone number", { autocomplete: "username" })}
          <div class="field"><label for="li-pw">Password</label>
            <input id="li-pw" type="password" name="password" autocomplete="current-password" required></div>
          <button class="btn gold" type="submit">${forScreen("Let me in", "Log in")}</button>
          <p class="muted">New here? <a href="#" id="to-signup">Make an account</a></p>
        </form>
        <form class="panel" id="find">
          <div class="panel-head"><h2>Find a list</h2></div>
          ${phoneField("fd-phone", "Their phone number", { autocomplete: "off" })}
          <div class="field"><label for="fd-name">Their full name</label>
            <input id="fd-name" name="name" placeholder="First Last" maxlength="100" autocomplete="off" required></div>
          <button class="btn mint" type="submit">Find it</button>
          <p class="muted">Only public lists can be found.</p>
        </form>
      </div>
      <div class="panel">
        <div class="panel-head"><h2>Demo</h2></div>
        <p>Try it on a short example list. No account needed, and nothing is saved.</p>
        <a class="btn" href="/demo.html">Try the demo</a>
      </div>
    </div>`;
  $("#to-signup").addEventListener("click", (e) => { e.preventDefault(); renderHome("signup"); });
  $("#login").addEventListener("submit", (e) => {
    e.preventDefault();
    const f = e.target;
    authSubmit(f, "/api/login", { country: f.country.value, phone: f.phone.value, password: f.password.value });
  });
  $("#find").addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    const btn = f.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      const { token } = await api("/api/find", { method: "POST", body: { country: f.country.value, phone: f.phone.value, name: f.name.value } });
      location.href = `/s/${encodeURIComponent(token)}`;
    } catch (err) {
      toast(err.message, true);
      btn.disabled = false;
    }
  });
}

async function authSubmit(form, path, body) {
  const btn = form.querySelector("button[type=submit]");
  btn.disabled = true;
  try {
    await api(path, { method: "POST", body });
    location.reload();
  } catch (err) {
    toast(err.message, true);
    btn.disabled = false;
  }
}

// =====================================================================================
// Modals
// =====================================================================================

function openModal(html, { wide = false, onClose } = {}) {
  const back = document.createElement("div");
  back.className = "modal-back";
  back.innerHTML = `<div class="modal ${wide ? "wide" : ""}" role="dialog" aria-modal="true">${html}</div>`;
  document.body.append(back);
  const prevFocus = document.activeElement;
  const onKey = (e) => { if (e.key === "Escape") close(); };
  function close() {
    document.removeEventListener("keydown", onKey);
    back.remove();
    prevFocus?.focus?.();
    onClose?.();
    m.onClose?.();
  }
  document.addEventListener("keydown", onKey);
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  const first = back.querySelector("[autofocus], input, textarea, select, button");
  first?.focus();
  const m = { el: back.firstElementChild, close, onClose: null }; // m.onClose: extra cleanup a caller can set
  return m;
}

// =====================================================================================
// Comparison engines
// =====================================================================================

/** Binary search for where `candidate` goes in `ranked` (best first). */
class InsertSearch {
  constructor(ranked, candidate) {
    this.ranked = ranked;
    this.candidate = candidate;
    this.lo = 0;
    this.hi = ranked.length;
    this.stack = [];
  }
  get done() { return this.lo >= this.hi; }
  get result() { return this.lo; }
  get asked() { return this.stack.length; }
  get remaining() { return this.done ? 0 : Math.ceil(Math.log2(this.hi - this.lo + 1)); }
  get mid() { return (this.lo + this.hi) >> 1; }
  current() { return { left: this.candidate, right: this.ranked[this.mid] }; }
  answer(wantLeftMore) {
    this.stack.push([this.lo, this.hi]);
    if (wantLeftMore) this.hi = this.mid;
    else this.lo = this.mid + 1;
  }
  undo() { [this.lo, this.hi] = this.stack.pop(); }
}

/** Guided merge of two ranked lists: compare heads, take the winner. */
class MergeSearch {
  constructor(a, b) {
    this.a = a; this.b = b; this.i = 0; this.j = 0; this.out = []; this.stack = [];
  }
  get done() { return this.i >= this.a.length || this.j >= this.b.length; }
  get result() { return [...this.out, ...this.a.slice(this.i), ...this.b.slice(this.j)]; }
  get asked() { return this.stack.length; }
  get remaining() { return this.done ? 0 : this.a.length - this.i + this.b.length - this.j - 1; }
  current() { return { left: this.a[this.i], right: this.b[this.j] }; }
  answer(leftWins) {
    this.stack.push([this.i, this.j]);
    this.out.push(leftWins ? this.a[this.i++] : this.b[this.j++]);
  }
  undo() { [this.i, this.j] = this.stack.pop(); this.out.pop(); }
}

function vsCard(item, tag, isNew) {
  return `
    <div class="vs-card ${isNew ? "new" : ""}">
      <div class="tag">${esc(tag)}</div>
      ${item.image_url ? `<img class="vs-img" src="${esc(item.image_url)}" alt="">` : ""}
      <div class="item-title">${esc(item.title)}</div>
      <div class="item-meta">${priceHtml(item)}</div>
      ${item.description ? `<div class="item-desc clamp">${esc(firstLine(item.description))}</div>` : ""}
    </div>`;
}

/**
 * Drive a comparison engine through the comparison screen.
 * Resolves with engine.result, or null if the user cancels.
 */
function runCompare(engine, opts) {
  if (engine.done) return Promise.resolve(engine.result);
  return new Promise((resolve) => {
    let finished = false;
    const m = openModal(`<div id="cmp"></div>`, {
      wide: true,
      onClose: () => { document.removeEventListener("keydown", onKey, true); if (!finished) resolve(null); },
    });
    const box = $("#cmp", m.el);

    function draw() {
      const { left, right } = engine.current();
      const total = engine.asked + engine.remaining;
      box.innerHTML = `
        <div class="panel-head"><h2>${esc(opts.heading)}</h2><span class="spacer"></span>
          <button class="btn ghost small" data-k="cancel">Cancel <kbd>esc</kbd></button></div>
        <div class="question">${opts.question(left, right)}</div>
        <div class="versus">
          ${vsCard(left, opts.leftTag, opts.leftIsNew)}
          <div class="vs">VS</div>
          ${vsCard(right, opts.rightTag(engine), false)}
        </div>
        <div class="answer-row">
          <button class="btn huge gold" data-k="left">${opts.leftLabel} <kbd>←</kbd> <kbd>1</kbd></button>
          <button class="btn huge" data-k="right">${opts.rightLabel} <kbd>→</kbd> <kbd>2</kbd></button>
        </div>
        <div class="progress">
          ${engine.remaining === 1 ? forScreen("Last question (probably)", "Last question") : `About ${engine.remaining} more questions`}
          <div class="pips">${Array.from({ length: total }, (_, k) => `<span class="pip ${k < engine.asked ? "done" : ""}"></span>`).join("")}</div>
        </div>
        <div class="modal-foot">
          <button class="btn small" data-k="undo" ${engine.asked ? "" : "disabled"}>Undo <kbd>u</kbd></button>
        </div>`;
    }

    function step(k) {
      if (k === "cancel") return m.close();
      if (k === "undo") { if (engine.asked) engine.undo(); return draw(); }
      engine.answer(k === "left");
      if (engine.done) {
        finished = true;
        m.close();
        resolve(engine.result);
      } else draw();
    }

    function onKey(e) {
      if (e.target.closest?.("input, textarea")) return;
      const map = { ArrowLeft: "left", 1: "left", ArrowRight: "right", 2: "right", u: "undo", Backspace: "undo" };
      if (map[e.key]) { e.preventDefault(); e.stopPropagation(); step(map[e.key]); }
    }
    document.addEventListener("keydown", onKey, true);
    box.addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (b) step(b.dataset.k); });
    draw();
  });
}

/** Find where `candidate` belongs in list `listName` (excluding itself). Null if cancelled. */
function findPosition(candidate, listName, heading) {
  const ranked = S.lists[listName].filter((i) => i.id !== candidate.id);
  const engine = new InsertSearch(ranked, candidate);
  return runCompare(engine, {
    heading,
    question: (l, r) => `Do you want <em>${esc(l.title)}</em> more or less than <strong>${esc(r.title)}</strong>?`,
    leftTag: isPhone() ? "this item" : "the new hotness",
    leftIsNew: true,
    rightTag: (e) => `currently #${e.mid + 1}${S.split ? " in " + LIST_NAMES[listName].toLowerCase() : ""}`,
    leftLabel: "More",
    rightLabel: "Less",
  });
}

// =====================================================================================
// Item form
// =====================================================================================

function linkRow(l = {}) {
  return `
    <div class="link-row">
      <input name="url" placeholder="https://…" value="${esc(l.url || "")}">
      <input name="label" placeholder="label (Amazon, REI…)" value="${esc(l.label || "")}">
      <input name="lprice" type="number" min="0" step="0.01" placeholder="price" value="${l.price ?? ""}">
      <button type="button" class="btn ghost small" data-rm title="Remove link">✕</button>
    </div>`;
}

function openItemForm(item = null) {
  const isNew = !item;
  const defaultList = S.split ? "want" : "all";
  const m = openModal(`
    <form id="item-form">
      <div class="panel-head"><h2>${isNew ? forScreen("New thing", "New item") : forScreen("Edit thing", "Edit item")}</h2></div>
      <div class="field"><label>Title</label><input name="title" required maxlength="200" autofocus value="${esc(item?.title || "")}"></div>
      <div class="field"><label>Description</label><textarea name="description" maxlength="5000" placeholder="size, color, why you want it…">${esc(item?.description || "")}</textarea></div>
      <div class="row">
        <div class="field"><label>Price <span class="muted">(blank = cheapest link)</span></label>
          <input name="price" type="number" min="0" step="0.01" value="${item?.price ?? ""}"></div>
        <div class="field"><label>Category</label>
          <select name="category">
            <option value="">None</option>
            ${S.categories.map((c) => `<option value="${c.id}" ${c.id === (isNew ? (typeof listCategory === "number" ? listCategory : null) : item.category_id) ? "selected" : ""}>${esc(c.name)}</option>`).join("")}
            <option value="new">＋ New category…</option>
          </select>
          <input name="newcat" class="hidden" maxlength="40" placeholder="New category name" style="margin-top:8px"></div>
        ${S.split && isNew ? `
        <div class="field shrink"><label>Which list?</label>
          <div class="seg">
            <label><input type="radio" name="list" value="need"><span class="need">Need</span></label>
            <label><input type="radio" name="list" value="want" checked><span class="want">Want</span></label>
          </div></div>` : ""}
      </div>
      <div class="field"><label>Picture <span class="muted">(optional)</span></label>
        <div class="dropzone" id="dropzone" tabindex="0" role="button" aria-label="Add a picture: drop, paste or choose a file">
          <img class="dz-preview hidden" alt="">
          <div class="dz-text">
            <span class="dz-hint">Drop a picture here, paste one, or</span>
            <button type="button" class="btn small" data-img="pick">Choose a file</button>
            <button type="button" class="btn ghost small hidden" data-img="remove">✕ Remove</button>
          </div>
          <input type="file" name="image" accept="${IMAGE_TYPES.join(",")}" class="hidden">
        </div></div>
      <div class="field"><label>Links</label><div id="links">${(item?.links || []).map(linkRow).join("")}</div>
        <button type="button" class="btn small" id="add-link">+ link</button></div>
      <div class="modal-foot">
        <button type="button" class="btn ghost" data-close>Cancel</button>
        <button type="submit" class="btn gold">${isNew ? "Rank it →" : "Save"}</button>
      </div>
    </form>`);
  const form = $("#item-form", m.el);
  const pic = imagePicker(form, item?.image_url || null);
  m.onClose = pic.dispose;
  $("#add-link", form).addEventListener("click", () => {
    $("#links", form).insertAdjacentHTML("beforeend", linkRow());
    $$("#links .link-row", form).at(-1).querySelector("input").focus();
  });
  form.category.addEventListener("change", () => {
    const isNewCat = form.category.value === "new";
    form.newcat.classList.toggle("hidden", !isNewCat);
    form.newcat.required = isNewCat;
    if (isNewCat) form.newcat.focus();
  });
  form.addEventListener("click", (e) => {
    if (e.target.closest("[data-rm]")) e.target.closest(".link-row").remove();
    if (e.target.closest("[data-close]")) m.close();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const num = (v) => (v === "" ? null : Number(v));
    const links = $$(".link-row", form)
      .map((r) => ({ url: r.querySelector("[name=url]").value.trim(), label: r.querySelector("[name=label]").value.trim(), price: num(r.querySelector("[name=lprice]").value) }))
      .filter((l) => l.url);
    const category_id = await resolveCategory(form.category.value, form.newcat.value);
    if (category_id === undefined) return; // creating the new category failed
    const fields = { title: form.title.value.trim(), description: form.description.value.trim(), price: num(form.price.value), links, category_id };
    if (!isNew) {
      const ok = await act(async () => {
        await api(`/api/items/${item.id}`, { method: "PUT", body: fields });
        if (pic.blob) await uploadImage(item.id, pic.blob);
        else if (pic.removed) await api(`/api/items/${item.id}/image`, { method: "DELETE" });
      }, "Saved");
      if (ok) m.close();
      return;
    }
    const list = S.split ? form.querySelector("[name=list]:checked").value : "all";
    const linkPrices = links.map((l) => l.price).filter((p) => p != null);
    const candidate = { ...fields, id: null, best_link_price: linkPrices.length ? Math.min(...linkPrices) : null };
    candidate.effective_price = fields.price ?? candidate.best_link_price;
    const blob = pic.blob;
    const previewUrl = blob ? URL.createObjectURL(blob) : null;
    candidate.image_url = previewUrl;
    m.close();
    const position = await findPosition(candidate, list, "Where does it rank?");
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    if (position == null) return toast("Cancelled. Nothing added.");
    const ok = await act(async () => {
      const created = await api("/api/items", { method: "POST", body: { ...fields, list, position } });
      if (blob) {
        try { await uploadImage(created.id, blob); }
        catch (err) { toast(`Added, but the picture didn't upload: ${err.message}`, true); }
      }
    }, `Added at #${position + 1}`);
    if (ok) flipMascot();
  });
}

// --- Item pictures --------------------------------------------------------------------

const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const IMAGE_MAX_SIDE = 1600;          // bigger photos are shrunk to this before upload
const IMAGE_KEEP_BYTES = 1.5 * 1024 * 1024; // small enough files are sent untouched
const IMAGE_SERVER_MAX = 5 * 1024 * 1024;

/**
 * Make a picture ready to upload: small ones as they are (keeps GIFs animated), big ones
 * scaled down to IMAGE_MAX_SIDE and re-encoded as WebP (JPEG where WebP isn't supported).
 */
async function prepareImage(file) {
  if (!IMAGE_TYPES.includes(file.type)) throw new Error("Use a PNG, JPEG, GIF or WebP picture");
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error("That picture couldn't be read"); }
  const scale = Math.min(1, IMAGE_MAX_SIDE / Math.max(bmp.width, bmp.height));
  if (scale === 1 && file.size <= IMAGE_KEEP_BYTES) { bmp.close(); return file; }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d").drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const encode = (type) => new Promise((r) => canvas.toBlob(r, type, 0.85));
  let out = await encode("image/webp");
  if (!out || out.type !== "image/webp") out = await encode("image/jpeg");
  if (!out) throw new Error("That picture couldn't be processed");
  if (out.size > IMAGE_SERVER_MAX) throw new Error("That picture is too big, even shrunk");
  return out;
}

async function uploadImage(itemId, blob) {
  const res = await fetch(`/api/items/${itemId}/image`, {
    method: "PUT", body: blob, headers: { "Content-Type": blob.type || "application/octet-stream" }, credentials: "same-origin",
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const err = new Error(data.detail || res.statusText);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * The item form's picture field: drag and drop (anywhere on the form), paste, or the file
 * picker. Nothing is uploaded here; the form reads .blob (a new picture) or .removed.
 */
function imagePicker(form, currentUrl) {
  const zone = $("#dropzone", form);
  const preview = $(".dz-preview", zone);
  const hint = $(".dz-hint", zone);
  const pickBtn = $("[data-img=pick]", zone);
  const removeBtn = $("[data-img=remove]", zone);
  const input = $("input[type=file]", zone);
  const state = { blob: null, removed: false, dispose };
  let objectUrl = null;

  function show(url) {
    preview.src = url || "";
    preview.classList.toggle("hidden", !url);
    zone.classList.toggle("has-image", !!url);
    removeBtn.classList.toggle("hidden", !url);
    hint.textContent = url ? "Drop or paste to replace, or" : "Drop a picture here, paste one, or";
    pickBtn.textContent = url ? "Choose another" : "Choose a file";
  }
  function dispose() { if (objectUrl) URL.revokeObjectURL(objectUrl); objectUrl = null; }

  async function take(file) {
    if (!file) return;
    zone.classList.add("busy");
    try {
      const blob = await prepareImage(file);
      dispose();
      objectUrl = URL.createObjectURL(blob);
      state.blob = blob;
      state.removed = false;
      show(objectUrl);
    } catch (e) {
      toast(e.message, true);
    } finally {
      zone.classList.remove("busy");
    }
  }

  pickBtn.addEventListener("click", () => input.click());
  zone.addEventListener("keydown", (e) => {
    if (e.target === zone && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); input.click(); }
  });
  input.addEventListener("change", () => { take(input.files[0]); input.value = ""; });
  removeBtn.addEventListener("click", () => {
    dispose();
    state.blob = null;
    state.removed = !!currentUrl;
    show(null);
  });

  // Drop anywhere on the form's dialog, so a near miss doesn't make the browser open the file.
  const target = form.closest(".modal-back") || form;
  let depth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
  target.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; zone.classList.add("over"); } });
  target.addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; zone.classList.remove("over"); } });
  target.addEventListener("dragover", (e) => { if (hasFiles(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; } });
  target.addEventListener("drop", (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    zone.classList.remove("over");
    take([...e.dataTransfer.files].find((f) => f.type.startsWith("image/")) || e.dataTransfer.files[0]);
  });
  // Paste a picture (e.g. a screenshot or a copied image) while the form is open.
  form.addEventListener("paste", (e) => {
    const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
    if (file) { e.preventDefault(); take(file); }
  });

  show(currentUrl);
  return state;
}

/** The form's category choice as an id (or null). Creates a new category if asked. */
async function resolveCategory(choice, newName) {
  if (choice === "") return null;
  if (choice !== "new") return Number(choice);
  try {
    const c = await api("/api/categories", {
      method: "POST",
      body: { name: newName.trim(), color: CATEGORY_COLORS[S.categories.length % CATEGORY_COLORS.length] },
    });
    S.categories.push(c);
    return c.id;
  } catch (e) {
    toast(e.message, true);
    return undefined;
  }
}

// =====================================================================================
// List view
// =====================================================================================

/** Which items fit the budget when buying strictly in rank order (needs before wants). */
function budgetCut() {
  const cut = {}; // list -> index of first item that doesn't fit
  if (S.budget == null) return cut;
  let left = S.budget;
  let stopped = false;
  for (const name of activeListNames()) {
    const items = S.lists[name];
    cut[name] = items.length;
    if (stopped) { cut[name] = 0; continue; }
    for (let k = 0; k < items.length; k++) {
      const p = items[k].effective_price;
      if (p == null) continue;
      if (p > left) { cut[name] = k; stopped = true; break; }
      left -= p;
    }
  }
  return cut;
}

let listBudget = null; // the List tab's budget filter; not saved, same as a buyer's
let listCategory = null; // null = all, "none" = uncategorized, or a category id

function ownerCard(item) {
  const other = item.list === "need" ? "want" : "need";
  return `
    <div>
      ${thumbHtml(item)}
      <div class="item-title">${esc(item.title)}</div>
      ${item.description ? `<div class="item-desc clamp">${esc(item.description)}</div>` : ""}
      <div class="item-meta">${pendingTag(item)} ${ageBadge(item)} ${categoryTag(item, S.categories)} ${priceHtml(item)} ${linksHtml(item)}</div>
    </div>
    <div class="item-actions menu">
      <button class="btn small" data-menu aria-haspopup="true" aria-label="Actions for ${esc(item.title)}">⋯</button>
      <div class="menu-pop hidden">
        <button data-a="edit">✎ Edit</button>
        <button data-a="rerank">↕ Re-rank</button>
        ${S.split ? `<button data-a="move">⇄ Move to ${LIST_NAMES[other].toLowerCase()}</button>` : ""}
        <button data-a="purchased">✓ Got it!</button>
        <button data-a="removed" class="danger">✕ Remove</button>
      </div>
    </div>`;
}

keepPathsDrawn(() => tab === "list");

function renderPaths() {
  const box = $("#paths");
  if (!box) return;
  showFilterCount(listCategory, listBudget);
  box.className = `columns ${S.split ? "split" : ""}`;
  box.innerHTML = activeListNames().map((name) => {
    const items = scopeToCategory(S.lists[name], listCategory);
    return `
    <section>
      ${S.split ? `<div class="list-title"><h2>${LIST_NAMES[name]}</h2><span class="pill ${name}">${items.length}</span></div>` : ""}
      <ol class="path">${pathHtml(items, listBudget, ownerCard, listCategory == null ? "Nothing here yet." : "Nothing in this category.")}</ol>
    </section>`;
  }).join("");
  drawPaths(box);
}

function renderList() {
  const total = activeListNames().reduce((n, k) => n + S.lists[k].length, 0);
  view.innerHTML = `
    <div class="panel">
      <div class="panel-head">
        <h2>${S.split ? "Needs & wants" : "Your wishlist"}</h2>
        <span class="muted">${total} ranked</span>
        <span class="spacer"></span>
        <div class="toolbar">
          ${total ? `${filterButtonHtml}
          <div class="filters" id="filters">
            ${S.categories.length ? `<span id="cat-slot"></span>` : ""}
            <span id="budget-slot"></span>
          </div>` : ""}
          <button class="btn gold" id="add" aria-label="Add item">${forScreen("+ Add a thing", "+")}</button>
        </div>
      </div>
      ${total === 0 ? `
        <div class="empty">${penny("big")}
          <p>${forScreen("An empty list! Add the first thing you want.<br>After that, every new thing has to fight for its spot.", "Your list is empty.")}</p></div>`
        : `<div id="paths"></div>`}
    </div>`;
  $("#add").addEventListener("click", () => openItemForm());
  // Forget a filter whose category was deleted.
  if (typeof listCategory === "number" && !S.categories.some((c) => c.id === listCategory)) listCategory = null;
  if (total && S.categories.length) {
    const all = activeListNames().flatMap((k) => S.lists[k]);
    $("#cat-slot").replaceWith(categoryFilter(S.categories, all, (c) => { listCategory = c; renderPaths(); }, { initial: listCategory }));
  }
  if (total) $("#budget-slot").replaceWith(budgetField((b) => { listBudget = b; renderPaths(); }, listBudget));
  view.onclick = onListClick;
  view.onkeydown = null;
  wireFilterButton(view);
  if (total) onCardOpen($("#paths"), openItemDetail);
  renderPaths();
}

function openItemDetail(id, from) {
  // Same scope as the path, so the detail shows the same rank as the card.
  const item = activeListNames().flatMap((n) => scopeToCategory(S.lists[n], listCategory)).find((i) => i.id === id);
  if (!item) return;
  const other = item.list === "need" ? "want" : "need";
  const d = openDetail(item, from, {
    split: S.split,
    category: categoryOf(item, S.categories),
    scope: scopeName(listCategory, S.categories),
    // Who RSVP'd stays hidden (and isn't even loaded) until the owner asks and confirms.
    notice: item.pending ? `
      <div class="rsvp-notice">
        <span class="pending-tag">⏳ Pending</span>
        <span>Someone said they'll get this.</span>
        <span class="spacer"></span>
        <button class="btn small ghost" data-reveal>🙈 Buyer hidden</button>
      </div>` : "",
    footer: `
      <div class="modal-foot detail-actions">
        <button class="btn small" data-a="edit">✎ Edit</button>
        <button class="btn small" data-a="rerank">↕ Re-rank</button>
        ${S.split ? `<button class="btn small" data-a="move">⇄ Move to ${LIST_NAMES[other].toLowerCase()}</button>` : ""}
        <button class="btn small ghost" data-a="removed">✕ Remove</button>
        <button class="btn mint" data-a="purchased">✓ Got it!</button>
      </div>`,
  });
  d.el.addEventListener("click", async (e) => {
    const reveal = e.target.closest("[data-reveal]");
    if (reveal) return revealBuyer(item, reveal);
    const a = e.target.closest("[data-a]");
    if (!a) return;
    d.close();
    doAction(a.dataset.a, item, item.list);
  });
}

async function revealBuyer(item, btn) {
  if (!(await confirmSmall("Reveal buyer?", { yes: "Reveal" }))) return;
  try {
    const b = await api(`/api/items/${item.id}/buyer`);
    const el = document.createElement("span");
    el.className = "buyer";
    el.innerHTML = `Buyer: <b>${esc(b.name)}</b>`;
    btn.replaceWith(el);
  } catch (err) {
    if (err.status === 401) return location.reload();
    toast(err.message, true);
  }
}

function findItem(id) {
  for (const k of activeListNames()) {
    const it = S.lists[k].find((i) => i.id === id);
    if (it) return it;
  }
}

/** Close every open item menu except `keep`. */
function closeMenus(keep = null) {
  $$(".menu-pop").forEach((p) => { if (p !== keep) p.classList.add("hidden"); });
  $("#me-btn")?.setAttribute("aria-expanded", String(!$("#me-pop").classList.contains("hidden")));
}
// Clicks anywhere outside a menu, and Escape, close open menus.
document.addEventListener("click", (e) => { if (!e.target.closest(".menu")) closeMenus(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });

async function onListClick(e) {
  const menuBtn = e.target.closest("[data-menu]");
  closeMenus(menuBtn?.nextElementSibling);
  if (menuBtn) return menuBtn.nextElementSibling.classList.toggle("hidden");
  const a = e.target.closest("[data-a]");
  if (!a) return;
  const li = a.closest("[data-id]");
  doAction(a.dataset.a, findItem(Number(li.dataset.id)), li.dataset.list);
}

async function doAction(action, item, listName) {
  switch (action) {
    case "edit": return openItemForm(item);
    case "rerank": {
      const pos = await findPosition(item, listName, `Re-rank: ${item.title}`);
      if (pos == null) return toast("Cancelled. Rank unchanged.");
      return act(() => api(`/api/items/${item.id}/place`, { method: "POST", body: { list: listName, position: pos } }), `Now #${pos + 1}`);
    }
    case "move": {
      const dest = listName === "need" ? "want" : "need";
      const pos = await findPosition(item, dest, `Move to ${LIST_NAMES[dest].toLowerCase()}`);
      if (pos == null) return toast("Cancelled. Not moved.");
      return act(() => api(`/api/items/${item.id}/place`, { method: "POST", body: { list: dest, position: pos } }), `Moved to ${LIST_NAMES[dest].toLowerCase()} #${pos + 1}`);
    }
    case "purchased":
    case "removed": {
      const ok = await act(() => api(`/api/items/${item.id}/status`, { method: "POST", body: { status: action } }),
        action === "purchased" ? (isPhone() ? `Moved ${item.title} to history` : `Treat yourself! ${item.title} → history`) : `Removed ${item.title}`);
      if (ok && action === "purchased") flipMascot();
    }
  }
}

// =====================================================================================
// Stats
// =====================================================================================

/** Rank → value score (top item = 100). */
function score(rank, n) {
  return S.curve === "exponential" ? 100 * Math.pow(0.8, rank) : (100 * (n - rank)) / n;
}

function sumPrices(items) {
  return items.reduce((s, i) => s + (i.effective_price ?? 0), 0);
}

/** 0/1 knapsack over priced items: maximize total score within the budget. */
function bestSet(items, budget) {
  const priced = items.filter((i) => i.effective_price != null && i.effective_price <= budget);
  const unit = Math.max(1, Math.ceil(budget / 4000)); // dollars per DP step, keeps the table small
  const cap = Math.floor(budget / unit);
  const w = priced.map((i) => Math.ceil(i.effective_price / unit));
  const best = new Float64Array(cap + 1);
  const keep = priced.map(() => new Uint8Array(cap + 1));
  priced.forEach((it, k) => {
    for (let c = cap; c >= w[k]; c--) {
      const v = best[c - w[k]] + it._score;
      if (v > best[c]) { best[c] = v; keep[k][c] = 1; }
    }
  });
  const chosen = [];
  let c = cap;
  for (let k = priced.length - 1; k >= 0; k--) if (keep[k][c]) { chosen.push(priced[k]); c -= w[k]; }
  return chosen.reverse();
}

function cumulativeChart(series) {
  // series: [{ name, color, items }]
  const W = 640, H = 220, P = 34;
  const maxN = Math.max(...series.map((s) => s.items.length), 1);
  const totals = series.map((s) => { let t = 0; return s.items.map((i) => (t += i.effective_price ?? 0)); });
  const maxY = Math.max(...totals.flat(), S.budget ?? 0, 1);
  const x = (k) => P + (k / maxN) * (W - P - 10);
  const y = (v) => H - P - (v / maxY) * (H - P - 12);
  const lines = series.map((s, si) => {
    let d = `M${x(0)},${y(0)}`;
    totals[si].forEach((t, k) => { d += ` H${x(k + 1)} V${y(t)}`; }); // step up at each item
    return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="3" shape-rendering="crispEdges"/>`;
  }).join("");
  const budget = S.budget != null
    ? `<line x1="${P}" x2="${W - 10}" y1="${y(S.budget)}" y2="${y(S.budget)}" stroke="#ffc93c" stroke-dasharray="6 5" stroke-width="2"/>
       <text x="${W - 12}" y="${y(S.budget) - 6}" text-anchor="end" style="fill:#ffc93c">budget ${money(S.budget, true)}</text>` : "";
  return `
    <svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cumulative cost by rank">
      <line x1="${P}" x2="${P}" y1="8" y2="${H - P}" stroke="#2d3e82" stroke-width="2"/>
      <line x1="${P}" x2="${W - 10}" y1="${H - P}" y2="${H - P}" stroke="#2d3e82" stroke-width="2"/>
      <text x="${P - 4}" y="16" text-anchor="end">${money(maxY, true)}</text>
      <text x="${P - 4}" y="${H - P}" text-anchor="end">$0</text>
      <text x="${(W + P) / 2}" y="${H - 8}" text-anchor="middle">rank →</text>
      ${budget}${lines}
      ${series.length > 1 ? series.map((s, k) => `<text x="${P + 10}" y="${24 + k * 18}" style="fill:${s.color}">■ ${esc(s.name)}</text>`).join("") : ""}
    </svg>`;
}

function renderStats() {
  const names = activeListNames();
  const all = [];
  names.forEach((name) => {
    const n = S.lists[name].length;
    S.lists[name].forEach((it) => all.push({ ...it, _score: score(it.rank, n) }));
  });
  const priced = all.filter((i) => i.effective_price != null);
  const unpriced = all.length - priced.length;

  const statTile = (k, v, s = "", cls = "") => `<div class="stat ${cls}"><div class="k">${k}</div><div class="v">${v}</div>${s ? `<div class="s">${s}</div>` : ""}</div>`;

  // Running totals
  const ordered = names.flatMap((n) => S.lists[n]);
  const totalsTiles = names.map((name) => {
    const items = S.lists[name];
    const label = S.split ? LIST_NAMES[name] + ": " : "";
    return [3, 5, 10].filter((k) => items.length > k).map((k) => statTile(`${label}top ${k}`, money(sumPrices(items.slice(0, k)), true), "", name)).join("")
      + statTile(`${label}whole list`, money(sumPrices(items), true), `${items.length} items`, name);
  }).join("");

  // Budget
  let budgetHtml = `<p class="muted">Set a budget to see how far down the list it gets you.</p>`;
  if (S.budget != null && all.length) {
    const cut = budgetCut();
    const inOrder = names.flatMap((n) => S.lists[n].slice(0, cut[n]));
    const spentInOrder = sumPrices(inOrder);
    const set = bestSet(all, S.budget);
    const setCost = sumPrices(set);
    budgetHtml = `
      <div class="stat-grid">
        ${statTile("Buying in rank order", `${inOrder.length} items`, `${money(spentInOrder)} spent, ${money(S.budget - spentInOrder)} left${S.split ? " · needs first" : ""}`)}
        ${statTile("Best set for the money", `${set.length} items`, `${money(setCost)} spent, ${money(S.budget - setCost)} left`)}
      </div>
      ${set.length ? `<p class="muted">Best set (most rank-value within budget, ${S.curve} curve):</p>
        <p>${set.map((i) => `<span class="chip">#${i.rank + 1}${S.split ? " " + i.list : ""} ${esc(i.title)} · ${money(i.effective_price, true)}</span>`).join(" ")}</p>` : ""}`;
  }

  // Value per dollar
  let vpdHtml = `<p class="muted">Add prices to at least two items to compare value per dollar.</p>`;
  if (priced.length >= 2) {
    const rows = priced.filter((i) => i.effective_price > 0).map((i) => ({ ...i, vpd: i._score / i.effective_price }));
    const sorted = [...rows].sort((a, b) => a.vpd - b.vpd);
    const median = sorted[Math.floor(sorted.length / 2)]?.vpd ?? 0;
    rows.sort((a, b) => b.vpd - a.vpd);
    const n = (i) => S.lists[i.list].length;
    vpdHtml = `
      <div class="table-scroll"><table>
        <tr><th>Item</th><th class="num">Rank</th><th class="num">Price</th><th class="num">Value / $</th><th></th></tr>
        ${rows.map((i) => {
          const topHalf = i.rank < n(i) / 2;
          const verdict = i.vpd >= median * 1.5 && topHalf ? "win" : i.vpd <= median * 0.5 && !topHalf ? "think" : "";
          return `<tr class="${verdict}"><td>${esc(i.title)}</td><td class="num">#${i.rank + 1}${S.split ? ` <span class="pill ${i.list}">${i.list}</span>` : ""}</td>
            <td class="num">${money(i.effective_price)}</td><td class="num">${(i.vpd * 100).toFixed(1)}</td>
            <td>${verdict === "win" ? `<span class="pill need">easy win</span>` : verdict === "think" ? `<span class="pill" style="background:var(--orange)">think again</span>` : ""}</td></tr>`;
        }).join("")}
      </table></div>
      <p class="muted">Value = rank turned into points (top item = 100), per $100 spent. Easy wins rank high but cost little; think-agains rank low and cost a lot.</p>`;
  }

  // Link savings & cooling off
  const savings = all.reduce((s, i) => {
    const ps = i.links.map((l) => l.price).filter((p) => p != null);
    return s + (ps.length >= 2 ? Math.max(...ps) - Math.min(...ps) : 0);
  }, 0);
  const proven = all.filter((i) => i.rank < 5 && daysSince(i.created_at) >= 30);

  const colors = { all: "#ffc93c", need: "#4dffb4", want: "#ff6fa8" };

  view.innerHTML = `
    <div class="panel">
      <div class="panel-head"><h2>Budget</h2><span class="spacer"></span>
        <form id="budget-form" class="row" style="max-width:520px">
          <div><label>I have</label><input name="budget" type="number" min="0" step="1" placeholder="$" value="${S.budget ?? ""}"></div>
          <div><label>Rank value curve</label>
            <select name="curve"><option value="linear" ${S.curve === "linear" ? "selected" : ""}>Linear</option>
            <option value="exponential" ${S.curve === "exponential" ? "selected" : ""}>Top-heavy</option></select></div>
          <button class="btn gold shrink" type="submit">Set</button>
        </form>
      </div>
      ${budgetHtml}
    </div>
    <div class="panel">
      <div class="panel-head"><h2>Running totals</h2><span class="spacer"></span>
        ${unpriced ? `<span class="muted">${unpriced} item${unpriced > 1 ? "s" : ""} without a price not counted</span>` : ""}</div>
      <div class="stat-grid">${totalsTiles || statTile("whole list", "$0")}
        ${savings > 0 ? statTile("Saved by cheapest links", money(savings), "vs. the priciest link") : ""}
        ${statTile("Proven wants", proven.length, "top 5 for 30+ days")}</div>
    </div>
    <div class="panel">
      <div class="panel-head"><h2>Cumulative cost</h2></div>
      ${ordered.length ? cumulativeChart(names.map((n) => ({ name: LIST_NAMES[n], color: colors[n], items: S.lists[n] }))) : `<p class="muted">Nothing to chart yet.</p>`}
    </div>
    <div class="panel">
      <div class="panel-head"><h2>Value per dollar</h2></div>
      ${vpdHtml}
    </div>
    ${byCategoryHtml(all)}`;

  $("#budget-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const b = e.target.budget.value;
    act(() => api("/api/settings", { method: "PUT", body: { budget: b === "" ? null : Number(b), curve: e.target.curve.value } }), "Budget set");
  });
}

/** Per-category breakdown: what's on the list, what it costs, what's been bought. */
function byCategoryHtml(active) {
  if (!S.categories.length) {
    return `<div class="panel"><div class="panel-head"><h2>By category</h2></div>
      <p class="muted">Make categories in Settings (or from the item form) to see a breakdown here.</p></div>`;
  }
  const bought = (history || []).filter((i) => i.status === "purchased");
  const groups = [...S.categories, { id: null, name: "Uncategorized", color: "#8fa0cf" }].map((c) => {
    const items = active.filter((i) => i.category_id === c.id);
    const got = bought.filter((i) => i.category_id === c.id);
    const top = items.reduce((best, i) => (!best || i.rank < best.rank ? i : best), null);
    return { c, items, cost: sumPrices(items), top, got, spent: sumPrices(got) };
  }).filter((g) => g.c.id != null || g.items.length || g.got.length);
  const maxCost = Math.max(...groups.map((g) => g.cost), 1);
  return `
    <div class="panel">
      <div class="panel-head"><h2>By category</h2></div>
      <div class="table-scroll"><table class="cat-table">
        <tr><th>Category</th><th class="num">On list</th><th>List cost</th><th>Highest ranked</th><th class="num">Bought</th><th class="num">Spent</th></tr>
        ${groups.map((g) => `
          <tr>
            <td><span class="cat-tag" style="--c:${esc(g.c.color)}">${esc(g.c.name)}</span></td>
            <td class="num">${g.items.length}</td>
            <td><div class="cost-cell"><span class="bar" style="--c:${esc(g.c.color)};width:${Math.round((g.cost / maxCost) * 100)}%"></span>${money(g.cost, true)}</div></td>
            <td>${g.top ? `#${g.top.rank + 1}${S.split ? ` ${g.top.list}` : ""} ${esc(g.top.title)}` : `<span class="muted">—</span>`}</td>
            <td class="num">${g.got.length}</td>
            <td class="num">${money(g.spent, true)}</td>
          </tr>`).join("")}
      </table></div>
      <p class="muted">"Highest ranked" is the item from that category furthest up its list.</p>
    </div>`;
}

// =====================================================================================
// History
// =====================================================================================

function renderHistory() {
  const bought = history.filter((i) => i.status === "purchased");
  const spent = sumPrices(bought);
  const byMonth = {};
  bought.forEach((i) => {
    const m = (i.closed_at || "").slice(0, 7);
    byMonth[m] ??= { need: 0, want: 0, all: 0 };
    byMonth[m][i.list] += i.effective_price ?? 0;
  });
  const months = Object.keys(byMonth).sort().reverse();

  view.innerHTML = `
    <div class="panel">
      <div class="panel-head"><h2>History</h2><span class="spacer"></span>
        <span class="muted">${bought.length} bought · ${money(spent)} spent</span></div>
      ${months.length ? `
        <table><tr><th>Month</th>${S.split ? `<th class="num">Needs</th><th class="num">Wants</th>` : ""}<th class="num">Total</th></tr>
        ${months.map((m) => { const r = byMonth[m]; return `<tr><td>${m}</td>${S.split ? `<td class="num">${money(r.need)}</td><td class="num">${money(r.want)}</td>` : ""}<td class="num">${money(r.need + r.want + r.all)}</td></tr>`; }).join("")}
        </table><br>` : ""}
      ${history.length ? `<ol class="items">${history.map((i) => `
        <li class="item" data-id="${i.id}">
          <span class="pill ${i.status}">${i.status === "purchased" ? "got it" : "removed"}</span>
          <div>${thumbHtml(i)}<div class="item-title">${esc(i.title)}</div>
            <div class="item-meta">${i.pending ? `<span class="pending-tag" title="A visitor said they'd get this">🎁 RSVP'd</span>` : ""}
              ${priceHtml(i)} ${linksHtml(i)} <span class="muted">· ${esc((i.closed_at || "").slice(0, 10))}</span></div></div>
          <div class="item-actions">
            ${i.pending ? `<button class="btn small ghost" data-reveal>🙈 Buyer hidden</button>` : ""}
            <button class="btn small" data-h="restore">↺ Back on the list</button>
            <button class="btn ghost small" data-h="delete">delete forever</button>
          </div>
        </li>`).join("")}</ol>`
      : `<div class="empty">${penny("big")}<p>Nothing bought or removed yet.</p></div>`}
    </div>`;

  view.onclick = async (e) => {
    const reveal = e.target.closest("[data-reveal]");
    if (reveal) return revealBuyer(history.find((i) => i.id === Number(reveal.closest(".item").dataset.id)), reveal);
    const b = e.target.closest("[data-h]");
    if (!b) return;
    const item = history.find((i) => i.id === Number(b.closest(".item").dataset.id));
    if (b.dataset.h === "delete") {
      if (b.dataset.armed) return act(() => api(`/api/items/${item.id}`, { method: "DELETE" }), "Deleted");
      b.dataset.armed = "1";
      b.textContent = "click again to delete";
      return;
    }
    // Restoring clears the RSVP (so it can be RSVP'd again), and with it who it was from.
    if (item.pending && !(await confirmSmall("Put it back? This clears the RSVP and who it was from.", { yes: "Put back" }))) return;
    let list = "all";
    if (S.split) {
      list = await pickList(item);
      if (!list) return;
    }
    const pos = await findPosition({ ...item, id: null }, list, `Back on the list: ${item.title}`);
    if (pos == null) return toast("Cancelled.");
    act(() => api(`/api/items/${item.id}/place`, { method: "POST", body: { list, position: pos } }), `Back at #${pos + 1}`);
  };
}

function pickList(item) {
  return new Promise((resolve) => {
    let chosen = null;
    const m = openModal(`
      <div class="panel-head"><h2>Need or want?</h2></div>
      <p>${esc(item.title)}</p>
      <div class="modal-foot">
        <button class="btn mint" data-l="need">Need</button>
        <button class="btn pink" data-l="want">Want</button>
      </div>`, { onClose: () => resolve(chosen) });
    m.el.addEventListener("click", (e) => {
      const b = e.target.closest("[data-l]");
      if (b) { chosen = b.dataset.l; m.close(); }
    });
  });
}

// =====================================================================================
// Settings
// =====================================================================================

function renderSettings() {
  const url = `${location.origin}/s/${S.share_token}`;
  const count = activeListNames().reduce((n, k) => n + S.lists[k].length, 0);
  view.innerHTML = `
    <div class="panel">
      <div class="panel-head"><h2>Share link</h2></div>
      <p class="muted">Anyone with this link can see your ranked list, but can't change it.</p>
      <div class="share-url">
        <input readonly value="${esc(url)}" id="share-url">
        <button class="btn gold shrink" id="copy">Copy</button>
        <a class="btn shrink" href="${esc(url)}" target="_blank" rel="noopener">Open</a>
      </div>
      <br><button class="btn small" id="rotate">New link (old one stops working)</button>

      <h3 class="detail-sub share-sub">Share just one category</h3>
      <p class="muted">A category link shows only that category, ranked #1, #2, #3… within it.
        Nothing else on your list is sent to people who open it. Handy for a gift registry.</p>
      ${S.categories.length ? `<ul class="cat-share-list">${S.categories.map(categoryShareRow).join("")}</ul>`
        : `<p class="muted">Make a category below, then come back here to share it.</p>`}
    </div>
    <div class="panel">
      <div class="panel-head"><h2>Categories</h2></div>
      <p class="muted">Group things however you like. Each item can have one category; you and buyers can filter the list by it.
        Click a color square to change its color.</p>
      ${S.categories.length ? `<ul class="cat-list">${S.categories.map((c) => {
        const n = activeListNames().reduce((k, l) => k + S.lists[l].filter((i) => i.category_id === c.id).length, 0);
        return `
        <li data-cat="${c.id}">
          <button type="button" class="swatch" style="--c:${esc(c.color)}" data-c="color" title="Change color" aria-label="Change color of ${esc(c.name)}"></button>
          <input value="${esc(c.name)}" maxlength="40" data-c="name" aria-label="Category name">
          <span class="muted">${n} on list</span>
          <button type="button" class="btn ghost small" data-c="delete">delete</button>
        </li>`;
      }).join("")}</ul>` : ""}
      <form id="cat-add" class="row" style="max-width:480px">
        <input name="name" maxlength="40" placeholder="New category, e.g. Outdoor gear" required>
        <button class="btn gold shrink" type="submit">+ Add</button>
      </form>
    </div>
    <div class="panel">
      <div class="panel-head"><h2>Needs & wants</h2><span class="spacer"></span>
        <span class="pill ${S.split ? "need" : ""}">${S.split ? "split" : "one list"}</span></div>
      <p class="muted">${S.split
        ? "Your list is split into needs and wants, each ranked on its own. Merging them puts everything back in one ranking."
        : "Split your list into needs (real gaps) and wants (everything else). Each keeps its order and you're never asked to weigh one against the other."}</p>
      <button class="btn ${S.split ? "" : "mint"}" id="split">${S.split ? "Merge into one list" : "Split into needs & wants"}</button>
    </div>
    <div class="panel">
      <div class="panel-head"><h2>Account</h2><span class="spacer"></span>
        <span class="pill ${me.user.is_public ? "need" : ""}">${me.user.is_public ? "public" : "private"}</span></div>
      <p>${esc(me.user.name)} <span class="muted">· ${esc(me.user.phone)}</span></p>
      <div class="check-row">
        <label class="check"><input type="checkbox" id="is-public" ${me.user.is_public ? "checked" : ""}> Public list</label>
        ${infoTip("set-public-tip", PUBLIC_INFO)}
      </div>
      <p class="muted">${me.user.is_public
        ? "People who know your phone number and full name can find your list from the home page."
        : "Nobody can find your list. Your share links above still work for whoever you send them to."}</p>
      <div class="account-actions">
        <button class="btn" id="logout">Log out</button>
        <button class="btn" id="change-pw">Change password</button>
        <span class="spacer"></span>
        <button class="btn ghost danger" id="delete-account">Delete account</button>
      </div>
    </div>`;

  $("#copy").addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(url); toast("Copied!"); }
    catch { $("#share-url").select(); toast("Press Ctrl+C to copy"); }
  });
  wireCategoryShares();
  $("#rotate").addEventListener("click", (e) => {
    if (!e.target.dataset.armed) { e.target.dataset.armed = "1"; e.target.textContent = "Sure? Click again"; return; }
    act(() => api("/api/share/rotate", { method: "POST" }), "New share link made");
  });
  $("#split").addEventListener("click", () => (S.split ? mergeLists() : splitList(count)));
  wireCategorySettings();
  $("#is-public").addEventListener("change", async (e) => {
    try {
      me = await api("/api/account", { method: "PUT", body: { is_public: e.target.checked } });
      toast(me.user.is_public ? "Your list can be found now" : "Your list is private now");
      render();
    } catch (err) {
      if (err.status === 401) return location.reload();
      e.target.checked = !e.target.checked;
      toast(err.message, true);
    }
  });
  $("#logout").addEventListener("click", logout);
  $("#change-pw").addEventListener("click", changePassword);
  $("#delete-account").addEventListener("click", deleteAccount);
}

/** Submit a modal form; keeps the modal open and shows the error if the server says no. */
function modalForm(m, onSubmit) {
  const form = $("form", m.el);
  form.querySelector("[data-close]").addEventListener("click", () => m.close());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    try {
      await onSubmit(form);
    } catch (err) {
      if (err.status === 401) return location.reload();
      toast(err.message, true);
      btn.disabled = false;
    }
  });
}

function changePassword() {
  const m = openModal(`
    <form>
      <div class="panel-head"><h2>Change password</h2></div>
      <div class="field"><label for="pw-cur">Current password</label>
        <input id="pw-cur" type="password" name="current" autocomplete="current-password" required autofocus></div>
      <div class="field"><label for="pw-new">New password</label>
        <input id="pw-new" type="password" name="new" autocomplete="new-password" minlength="10" maxlength="128" required>
        <p class="hint">10+ characters with at least 3 of: lowercase, uppercase, numbers, symbols. Or a passphrase of 16+ characters.
          Not your name or phone number.</p></div>
      <div class="field"><label for="pw-new2">New password again</label>
        <input id="pw-new2" type="password" name="new2" autocomplete="new-password" required></div>
      <p class="muted">You'll stay logged in here. Every other device gets logged out.</p>
      <div class="modal-foot"><button type="button" class="btn ghost" data-close>Cancel</button>
        <button class="btn gold" type="submit">Change it</button></div>
    </form>`);
  modalForm(m, async (f) => {
    if (f.new.value !== f.new2.value) {
      f.querySelector("button[type=submit]").disabled = false;
      return toast("The new passwords don't match", true);
    }
    await api("/api/account/password", { method: "PUT", body: { current: f.current.value, new: f.new.value } });
    m.close();
    toast("Password changed");
  });
}

function deleteAccount() {
  const active = activeListNames().reduce((n, k) => n + S.lists[k].length, 0);
  const m = openModal(`
    <form>
      <div class="panel-head"><h2>Delete account?</h2></div>
      <p>This deletes your account and everything on it, for good:</p>
      <ul class="delete-list">
        <li>${active} item${active === 1 ? "" : "s"} on your list, plus your history</li>
        <li>${S.categories.length} categor${S.categories.length === 1 ? "y" : "ies"}</li>
        <li>Your share links stop working</li>
      </ul>
      <p class="danger-text">There's no undo.</p>
      <div class="field"><label for="del-pw">Enter your password to confirm</label>
        <input id="del-pw" type="password" name="password" autocomplete="current-password" required autofocus></div>
      <div class="modal-foot"><button type="button" class="btn ghost" data-close>Keep my account</button>
        <button class="btn pink" type="submit">Delete forever</button></div>
    </form>`);
  modalForm(m, async (f) => {
    await api("/api/account", { method: "DELETE", body: { password: f.password.value } });
    location.hash = "";
    location.reload();
  });
}

function splitList(count) {
  if (!count) return act(() => api("/api/split", { method: "POST", body: { enabled: true, tags: {} } }), "Split on");
  const m = openModal(`
    <form id="tag-form">
      <div class="panel-head"><h2>Tag each item</h2></div>
      <p class="muted">Each list keeps the order these items have now. No new questions.</p>
      <ol class="items">${S.lists.all.map((i) => `
        <li class="item" style="grid-template-columns:auto 1fr auto">${rankBadge(i.rank)}
          <div class="item-title">${esc(i.title)}</div>
          <div class="seg">
            <label><input type="radio" name="t${i.id}" value="need"><span class="need">Need</span></label>
            <label><input type="radio" name="t${i.id}" value="want" checked><span class="want">Want</span></label>
          </div></li>`).join("")}</ol>
      <div class="modal-foot"><button type="button" class="btn ghost" data-close>Cancel</button><button class="btn mint" type="submit">Split it</button></div>
    </form>`, { wide: true });
  const form = $("#tag-form", m.el);
  form.querySelector("[data-close]").addEventListener("click", () => m.close());
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const tags = Object.fromEntries(S.lists.all.map((i) => [i.id, form.querySelector(`[name=t${i.id}]:checked`).value]));
    if (await act(() => api("/api/split", { method: "POST", body: { enabled: true, tags } }), "Split into needs & wants")) m.close();
  });
}

function mergeLists() {
  const needs = S.lists.need, wants = S.lists.want;
  const maxQ = needs.length && wants.length ? needs.length + wants.length - 1 : 0;
  const send = (order) => act(() => api("/api/split", { method: "POST", body: { enabled: false, order } }), "Merged into one list");
  if (!maxQ) return send([...needs, ...wants].map((i) => i.id));
  const m = openModal(`
    <div class="panel-head"><h2>Merge needs & wants</h2></div>
    <p>Two rankings have to become one. How?</p>
    <div class="modal-foot" style="justify-content:flex-start">
      <button class="btn gold" data-m="guided">Guided merge · up to ${maxQ} questions</button>
      <button class="btn" data-m="interleave">Interleave (need, want, need…) and fix by hand</button>
    </div>`);
  m.el.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-m]");
    if (!b) return;
    m.close();
    if (b.dataset.m === "interleave") {
      const order = [];
      for (let k = 0; k < Math.max(needs.length, wants.length); k++) {
        if (needs[k]) order.push(needs[k].id);
        if (wants[k]) order.push(wants[k].id);
      }
      return send(order);
    }
    const result = await runCompare(new MergeSearch(needs, wants), {
      heading: "Merging",
      question: () => "Which do you want more?",
      leftTag: "need",
      leftIsNew: false,
      rightTag: () => "want",
      leftLabel: "This need",
      rightLabel: "This want",
    });
    if (result == null) return toast("Cancelled. Still split.");
    send(result.map((i) => i.id));
  });
}

boot().catch((e) => { view.innerHTML = `<div class="panel">Couldn't load: ${esc(e.message)}</div>`; });


function wireCategorySettings() {
  const catById = (el) => S.categories.find((c) => c.id === Number(el.closest("[data-cat]").dataset.cat));
  const save = (c, changes, msg) =>
    act(() => api(`/api/categories/${c.id}`, { method: "PUT", body: { name: c.name, color: c.color, ...changes } }), msg);

  $("#cat-add").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = e.target.name.value.trim();
    act(() => api("/api/categories", { method: "POST", body: { name, color: CATEGORY_COLORS[S.categories.length % CATEGORY_COLORS.length] } }), `Added ${name}`);
  });
  $$(".cat-list [data-c]").forEach((el) => {
    const c = catById(el);
    if (el.dataset.c === "color") {
      el.addEventListener("click", () => {
        const next = CATEGORY_COLORS[(CATEGORY_COLORS.indexOf(c.color) + 1) % CATEGORY_COLORS.length];
        save(c, { color: next });
      });
    } else if (el.dataset.c === "name") {
      el.addEventListener("keydown", (e) => { if (e.key === "Enter") el.blur(); });
      el.addEventListener("change", () => {
        const name = el.value.trim();
        if (!name) { el.value = c.name; return; }
        save(c, { name }, "Renamed");
      });
    } else if (el.dataset.c === "delete") {
      el.addEventListener("click", () => {
        if (!el.dataset.armed) { el.dataset.armed = "1"; el.textContent = "sure? its items keep their rank"; return; }
        act(() => api(`/api/categories/${c.id}`, { method: "DELETE" }), `Deleted ${c.name}`);
      });
    }
  });
}


function categoryShareRow(c) {
  const token = S.category_links[c.id];
  const n = activeListNames().reduce((k, l) => k + S.lists[l].filter((i) => i.category_id === c.id).length, 0);
  const url = token ? `${location.origin}/s/${token}` : "";
  return `
    <li data-cat="${c.id}">
      <div class="cat-share-head">
        <span class="cat-tag" style="--c:${esc(c.color)}">${esc(c.name)}</span>
        <span class="muted">${n} on list</span>
        <span class="spacer"></span>
        ${token
          ? `<button class="btn small" data-s="rotate">New link</button>
             <button class="btn ghost small" data-s="off">Turn off</button>`
          : `<button class="btn small mint" data-s="make">Make link</button>`}
      </div>
      ${token ? `
      <div class="share-url">
        <input readonly value="${esc(url)}" aria-label="Share link for ${esc(c.name)}">
        <button class="btn gold shrink small" data-s="copy">Copy</button>
        <a class="btn shrink small" href="${esc(url)}" target="_blank" rel="noopener">Open</a>
      </div>` : ""}
    </li>`;
}

function wireCategoryShares() {
  $$(".cat-share-list [data-s]").forEach((el) => {
    const row = el.closest("[data-cat]");
    const c = S.categories.find((x) => x.id === Number(row.dataset.cat));
    const armed = (label) => {
      if (el.dataset.armed) return true;
      el.dataset.armed = "1";
      el.textContent = label;
      return false;
    };
    el.addEventListener("click", async () => {
      switch (el.dataset.s) {
        case "make":
          return act(() => api(`/api/categories/${c.id}/share`, { method: "POST" }), `${c.name} link made`);
        case "rotate":
          if (!armed("Sure? Old link stops")) return;
          return act(() => api(`/api/categories/${c.id}/share`, { method: "POST" }), `New ${c.name} link made`);
        case "off":
          if (!armed("Sure? Link stops working")) return;
          return act(() => api(`/api/categories/${c.id}/share`, { method: "DELETE" }), `${c.name} link turned off`);
        case "copy": {
          const input = $("input", row);
          try { await navigator.clipboard.writeText(input.value); toast("Copied!"); }
          catch { input.select(); toast("Press Ctrl+C to copy"); }
        }
      }
    });
  });
}
