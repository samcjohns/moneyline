// Shared helpers for the owner app and the public share page.

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

const fmt = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD" });
const fmt0 = new Intl.NumberFormat(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 });
export const money = (n, round = false) => (n == null ? "—" : (round ? fmt0 : fmt).format(n));

export function daysSince(sqlDate) {
  const t = Date.parse(sqlDate.replace(" ", "T") + "Z");
  return Math.max(0, Math.floor((Date.now() - t) / 86400000));
}

export function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : "#";
  } catch { return "#"; }
}

export function linkLabel(link) {
  if (link.label) return link.label;
  try { return new URL(link.url).hostname.replace(/^www\./, ""); } catch { return "link"; }
}

/**
 * Phones get a simpler version of some things. Keep this width in step with the phone
 * block at the end of style.css. In HTML use forScreen() (or the wide-only / phone-only
 * classes), which follows the screen as it resizes; isPhone() is for one-off text.
 */
export const isPhone = () => matchMedia("(max-width: 800px)").matches;
export const forScreen = (wide, phone) => `<span class="wide-only">${wide}</span><span class="phone-only">${phone}</span>`;

export async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || "GET",
    headers: opts.body ? { "Content-Type": "application/json" } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: "same-origin",
  });
  if (res.status === 204) return null;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    let msg = data.detail || res.statusText;
    if (Array.isArray(msg)) msg = msg.map((d) => d.msg).join("; ");
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return data;
}

export function toast(msg, isErr = false) {
  let stack = $(".toast-stack");
  if (!stack) {
    stack = document.createElement("div");
    stack.className = "toast-stack";
    document.body.append(stack);
  }
  const el = document.createElement("div");
  el.className = "toast" + (isErr ? " err" : "");
  el.textContent = msg;
  stack.append(el);
  setTimeout(() => el.remove(), 2800);
}

// --- Penny, the pixel coin mascot ---------------------------------------------------

const PENNY = [
  "....kkkk....",
  "..kkggggkk..",
  ".kgwyyyyggk.",
  "kgwyyyyyyygk",
  "kgyyeyyeyygk",
  "kgyyeyyeyygk",
  "kgpyyyyyypgk",
  "kgyyymmyyygk",
  "kggyyyyyyggk",
  ".kggyyyyggk.",
  "..kkggggkk..",
  "....kkkk....",
];
// The same coin with her eyes shut.
const PENNY_BLINK = PENNY.map((row, y) => ({ 4: "kgyyyyyyyygk", 5: "kgyeeyyeeygk" })[y] ?? row);
const PENNY_COLORS = { k: "#3a2200", g: "#e09b00", y: "#ffc93c", w: "#fff3b0", e: "#1a1030", p: "#ff6fa8", m: "#7a1f48" };

export function penny(cls = "", { blink = false } = {}) {
  let rects = "";
  (blink ? PENNY_BLINK : PENNY).forEach((row, y) =>
    [...row].forEach((c, x) => {
      if (c !== ".") rects += `<rect x="${x}" y="${y}" width="1.02" height="1.02" fill="${PENNY_COLORS[c]}"/>`;
    }),
  );
  return `<svg class="penny ${cls}" viewBox="0 0 12 12" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
}

// --- Item rendering --------------------------------------------------------------------

export function priceHtml(item) {
  const p = item.effective_price;
  if (p == null) return `<span class="price none">no price</span>`;
  const fromLink = item.price == null && item.best_link_price != null;
  return `<span class="price" title="${fromLink ? "cheapest link" : ""}">${money(p)}</span>`;
}

export function linksHtml(item) {
  if (!item.links.length) return "";
  return `<span class="links">${item.links
    .map((l) => `<a class="chip" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">${esc(linkLabel(l))}${l.price != null ? " · " + money(l.price) : ""}</a>`)
    .join("")}</span>`;
}

/** Small square picture for a card (fixed size in CSS, so the path's layout doesn't shift). */
export function thumbHtml(item) {
  return item.image_url ? `<img class="thumb" src="${esc(item.image_url)}" alt="" loading="lazy" decoding="async">` : "";
}

/** "Pending" tag for an item a visitor has RSVP'd for. */
export function pendingTag(item) {
  return item.pending ? `<span class="pending-tag" title="Someone has said they'll get this">⏳ Pending</span>` : "";
}

export function rankBadge(rank) {
  const n = rank + 1;
  return `<div class="rank ${n <= 3 ? "r" + n : ""}">${n}</div>`;
}

/** Days an item must stay on the list to count as a long-term want, not an impulse. */
export const NEW_DAYS = 5;
export const PROVEN_DAYS = 30;

/** "New !" under 5 days, "★ Proven want" over 30 days, nothing in between. */
export function ageBadge(item) {
  if (!item.created_at) return "";
  const d = daysSince(item.created_at);
  if (d < NEW_DAYS) return `<span class="age new">New <span class="bang" aria-hidden="true">!</span></span>`;
  if (d > PROVEN_DAYS) return `<span class="age proven" title="Wanted for over ${PROVEN_DAYS} days: not an impulse">★ Proven want</span>`;
  return "";
}

/** First line of a description, for compact views. */
export const firstLine = (s) => (s || "").split("\n")[0];

// --- The path: ranked items as stops on a winding road ----------------------------------

/** Items priced at or under `budget` (in rank order), and the rest (also in rank order). */
export function partitionByBudget(items, budget) {
  if (budget == null) return { inRange: items, over: [] };
  const fits = (i) => i.effective_price != null && i.effective_price <= budget;
  return { inRange: items.filter(fits), over: items.filter((i) => !fits(i)) };
}

/** The card used when a page doesn't bring its own (the demo). */
const basicCard = (it) => `
  <div>
    <div class="item-title">${esc(it.title)}</div>
    ${it.description ? `<div class="item-desc clamp">${esc(it.description)}</div>` : ""}
    <div class="item-meta">${pendingTag(it)} ${ageBadge(it)} ${priceHtml(it)}</div>
  </div>`;

/**
 * The <li>s of one path. With a budget, affordable items come first and the rest follow
 * under the budget line, each group in rank order. Rank numbers stay the real ranks.
 * `card(item)` returns the inside of an item's card.
 */
export function pathHtml(items, budget, card = basicCard, empty = "Nothing here yet.") {
  if (!items.length) return `<li class="empty muted">${esc(empty)}</li>`;
  const { inRange, over } = partitionByBudget(items, budget);
  let k = 0;
  const stop = (it, isOver) => `
    <li class="stop ${k % 2 ? "right" : "left"}${isOver ? " over-budget" : ""}${it.pending ? " pending" : ""}" style="--i:${k++}" data-id="${it.id}" data-list="${it.list}">
      ${rankBadge(it.rank)}
      <div class="item" tabindex="0" aria-label="${esc(it.title)}: open details">${card(it)}</div>
    </li>`;
  const upTo = budget != null ? `${money(budget, true)} or less` : "";
  let html = `<li class="path-cap${upTo ? "" : " wide-only"}"><span><span class="wide-only">★ most wanted${upTo ? " · " : ""}</span>${upTo}</span></li>`;
  if (budget != null && !inRange.length) html += `<li class="path-note muted">Nothing here fits ${money(budget, true)} yet.</li>`;
  html += inRange.map((i) => stop(i, false)).join("");
  if (over.length && budget != null) {
    html += `<li class="budget-line"><span>over ${money(budget, true)}${over.some((i) => i.effective_price == null) ? " · or no price" : ""}</span></li>`;
    html += over.map((i) => stop(i, true)).join("");
  }
  return html;
}

/**
 * Draw the road behind each .path: from the cap (if showing) down through every rank node, stepping
 * sideways in the gap above each stop. Uses offset* (not getBoundingClientRect) so the
 * stops' entrance animation doesn't skew the measurement.
 */
export function drawPaths(root = document) {
  $$(".path", root).forEach((ol) => {
    const old = $(".trail", ol);
    if (old) old.parentNode.removeChild(old);
    const stops = $$(".stop", ol);
    if (!stops.length) return;
    const nodes = stops.map((st) => {
      const r = $(".rank", st);
      return { x: Math.round(st.offsetLeft + r.offsetLeft + r.offsetWidth / 2), y: Math.round(st.offsetTop + r.offsetTop + r.offsetHeight / 2) };
    });
    const cap = $(".path-cap", ol);
    let x = nodes[0].x;
    let y = cap?.offsetHeight ? cap.offsetTop + cap.offsetHeight : nodes[0].y;
    let all = `M${x},${y}`;
    const segs = [];
    stops.forEach((st, k) => {
      const n = nodes[k];
      let d = `M${x},${y}`;
      if (n.x !== x) d += ` V${st.offsetTop - 22} H${n.x}`; // turn in the gap above the stop
      d += ` V${n.y}`;
      segs.push(`<path class="dash${st.classList.contains("over-budget") ? " over" : ""}" d="${d}"/>`);
      all += d.slice(d.indexOf(" "));
      ({ x, y } = n);
    });
    ol.insertAdjacentHTML("afterbegin", `
      <svg class="trail" aria-hidden="true" shape-rendering="crispEdges">
        <path class="edge" d="${all}"/><path class="road" d="${all}"/>${segs.join("")}
      </svg>`);
  });
}

/** Redraw paths on resize and once web fonts have loaded (both change the layout). */
export function keepPathsDrawn(shouldDraw = () => true) {
  let frame = 0;
  const redraw = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => shouldDraw() && drawPaths()); };
  window.addEventListener("resize", redraw);
  document.fonts?.ready.then(redraw);
}

/** The Filter button shown on phones, which opens and closes the filters (always visible on wider screens). */
export const filterButtonHtml = `<button type="button" class="btn filter-btn phone-only" aria-expanded="false" aria-controls="filters">Filter</button>`;

export function wireFilterButton(root) {
  const btn = $(".filter-btn", root);
  btn?.addEventListener("click", () => {
    const open = $("#filters", root).classList.toggle("open");
    btn.setAttribute("aria-expanded", String(open));
  });
}

/** Mark the Filter button with how many filters are on, so a closed one still shows it. */
export function showFilterCount(...filters) {
  const btn = $(".filter-btn");
  if (!btn) return;
  const n = filters.filter((f) => f != null).length;
  btn.textContent = n ? `Filter (${n})` : "Filter";
  btn.classList.toggle("on", n > 0);
}

/** "Budget $[    ]" filter. Calls onChange(number | null) as the user types. */
export function budgetField(onChange, initial = null) {
  const el = document.createElement("div");
  el.className = "budget-field";
  el.innerHTML = `
    <label for="budget-filter">Budget</label>
    <span class="dollar">$</span>
    <input id="budget-filter" type="number" min="0" step="1" inputmode="decimal" placeholder="any" value="${initial ?? ""}">
    <button type="button" class="btn ghost small ${initial == null ? "hidden" : ""}" data-clear>clear</button>`;
  const input = $("input", el);
  const clear = $("[data-clear]", el);
  const update = () => {
    const v = input.value.trim();
    const n = v === "" ? null : Number(v);
    const ok = n != null && !Number.isNaN(n) && n >= 0;
    clear.classList.toggle("hidden", !ok);
    onChange(ok ? n : null);
  };
  input.addEventListener("input", update);
  clear.addEventListener("click", () => { input.value = ""; update(); input.focus(); });
  return el;
}

// --- Item detail: the clicked card grows into a full view over a lightly dimmed page ----

function detailHtml(item, { split = false, footer = "", notice = "", category = null, scope = null } = {}) {
  const linkPrices = item.links.map((l) => l.price).filter((p) => p != null);
  const cheapest = linkPrices.length ? Math.min(...linkPrices) : null;
  const priciest = linkPrices.length ? Math.max(...linkPrices) : null;
  const handPriced = item.price != null && cheapest != null && item.price !== cheapest;
  const days = item.created_at ? daysSince(item.created_at) : null;
  const catTag = category && !scope ? `<span class="cat-tag" style="--c:${esc(category.color)}">${esc(category.name)}</span>` : "";
  const phoneKicker = [scope ? `#${item.rank + 1} in ${esc(scope)}` : "", split && item.list !== "all" ? `${item.list}s` : "", catTag]
    .filter(Boolean).join(" ");
  const notes = [];
  if (handPriced) notes.push(`links from ${money(cheapest)}`);
  if (priciest != null && priciest > cheapest) notes.push(`cheapest link saves ${money(priciest - cheapest)}`);
  const linkRows = item.links.map((l) => {
    let host = "";
    try { host = new URL(l.url).hostname.replace(/^www\./, ""); } catch {}
    const best = l.price != null && l.price === cheapest && linkPrices.length > 1;
    return `
      <li><a class="detail-link" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">
        <span class="dl-label">${esc(linkLabel(l))}</span>
        ${l.label && host ? `<span class="muted dl-host">${esc(host)}</span>` : ""}
        <span class="dl-spacer"></span>
        ${best ? `<span class="pill need">cheapest</span>` : ""}
        <span class="price">${l.price != null ? money(l.price) : ""}</span>
        <span class="dl-go">↗</span>
      </a></li>`;
  }).join("");
  return `
    <button class="btn ghost small detail-x" data-close aria-label="Close">✕ <kbd>esc</kbd></button>
    <div class="detail-head">
      ${rankBadge(item.rank)}
      <div>
        <div class="kicker wide-only">#${item.rank + 1} ${scope ? `in ${esc(scope)}` : "most wanted"}${split && item.list !== "all" ? ` · ${item.list}s` : ""}
          ${catTag}</div>
        ${phoneKicker ? `<div class="kicker phone-only">${phoneKicker}</div>` : ""}
        <h2 class="detail-title" id="detail-title">${esc(item.title)}</h2>
      </div>
    </div>
    ${notice}
    ${item.image_url ? `<a class="detail-img" href="${esc(item.image_url)}" target="_blank" rel="noopener noreferrer" title="Open full size">
      <img src="${esc(item.image_url)}" alt="${esc(item.title)}"></a>` : ""}
    <div class="detail-price">
      ${item.effective_price != null ? `<span class="price big">${money(item.effective_price)}</span>` : `<span class="price none">no price yet</span>`}
      ${notes.length ? `<span class="muted">${notes.join(" · ")}</span>` : ""}
    </div>
    ${item.description ? `<div class="detail-desc">${esc(item.description)}</div>` : `<div class="detail-desc muted">No description.</div>`}
    ${item.links.length ? `<h3 class="detail-sub">Where to get it</h3><ul class="detail-links">${linkRows}</ul>` : ""}
    ${days != null ? `<div class="detail-meta"><span class="muted">${days === 0 ? "Added today" : `On the list for ${days} day${days === 1 ? "" : "s"}`}</span> ${ageBadge(item)}</div>` : ""}
    ${footer}`;
}

/**
 * A small yes/no dialog over everything else (the detail view included). Resolves true
 * for yes; Escape, a click outside or "no" resolve false. Escape doesn't reach the
 * detail view underneath, so only this dialog closes.
 */
export function confirmSmall(message, { yes = "Yes", no = "Cancel" } = {}) {
  return new Promise((resolve) => {
    const back = document.createElement("div");
    back.className = "modal-back soft confirm-back";
    back.innerHTML = `
      <div class="modal confirm" role="alertdialog" aria-modal="true" aria-labelledby="confirm-msg">
        <p id="confirm-msg">${esc(message)}</p>
        <div class="modal-foot">
          <button class="btn ghost small" data-no>${esc(no)}</button>
          <button class="btn gold small" data-yes>${esc(yes)}</button>
        </div>
      </div>`;
    const prev = document.activeElement;
    const done = (v) => {
      window.removeEventListener("keydown", onKey, true);
      back.remove();
      prev?.focus?.();
      resolve(v);
    };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); done(false); } };
    window.addEventListener("keydown", onKey, true);
    back.addEventListener("mousedown", (e) => { if (e.target === back) { e.stopPropagation(); done(false); } });
    $("[data-no]", back).addEventListener("click", () => done(false));
    $("[data-yes]", back).addEventListener("click", () => done(true));
    document.body.append(back);
    $("[data-yes]", back).focus();
  });
}

/**
 * Open an item's detail view, growing out of `from` (its card on the path).
 * Returns { el, close }. Esc, the ✕ button or a click on the dimmed page closes it.
 */
export function openDetail(item, from, opts = {}) {
  const back = document.createElement("div");
  back.className = "modal-back soft";
  back.innerHTML = `<div class="modal detail" role="dialog" aria-modal="true" aria-labelledby="detail-title">${detailHtml(item, opts)}</div>`;
  document.body.append(back);
  const modal = back.firstElementChild;
  const onKey = (e) => { if (e.key === "Escape") close(); };
  function close() {
    document.removeEventListener("keydown", onKey);
    back.remove();
    from?.focus?.();
  }
  document.addEventListener("keydown", onKey);
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  $("[data-close]", modal).addEventListener("click", close);

  // Grow from the card: animate from the card's box to the modal's box.
  if (from && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const a = from.getBoundingClientRect();
    const b = modal.getBoundingClientRect();
    modal.style.transformOrigin = "top left";
    modal.animate(
      [
        { transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`, opacity: 0.4 },
        { transform: "none", opacity: 1 },
      ],
      { duration: 280, easing: "cubic-bezier(.22, 1, .36, 1)" },
    );
  }
  $("[data-close]", modal).focus({ preventScroll: true });
  return { el: modal, close };
}

/**
 * Open the detail view when a card on a path is clicked (or Enter/Space on a focused card).
 * Clicks on links, buttons and menus inside a card keep doing their own thing.
 */
export function onCardOpen(root, open) {
  const cardFrom = (e) => {
    if (e.target.closest("a, button, input, .menu")) return null;
    return e.target.closest(".stop .item");
  };
  root.addEventListener("click", (e) => {
    const card = cardFrom(e);
    if (card) open(Number(card.closest(".stop").dataset.id), card);
  });
  root.addEventListener("keydown", (e) => {
    if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".stop .item")) {
      e.preventDefault();
      open(Number(e.target.closest(".stop").dataset.id), e.target);
    }
  });
}

// --- Categories ----------------------------------------------------------------------

/** Retro palette new categories cycle through (the owner can change each one). */
export const CATEGORY_COLORS = ["#6fd3ff", "#4dffb4", "#ff6fa8", "#ffc93c", "#b18cff", "#ff8a3d", "#c6ff4d", "#ff7a6b"];

export function categoryOf(item, categories) {
  return categories.find((c) => c.id === item.category_id) || null;
}

export function categoryTag(item, categories) {
  const c = categoryOf(item, categories);
  return c ? `<span class="cat-tag" style="--c:${esc(c.color)}">${esc(c.name)}</span>` : "";
}

/**
 * The items of one ranked list as seen through a category filter. Scoped to a category,
 * each item's rank becomes its place within that category (#1, #2, …), computed from the
 * list's order, so the overall rank never shows. Unscoped, items are returned unchanged.
 * `items` must be in rank order (the API returns them that way).
 */
export function scopeToCategory(items, cat) {
  if (cat == null) return items;
  return filterByCategory(items, cat).map((it, k) => ({ ...it, rank: k }));
}

/** Label for a scope, for "#1 in …": the category's name, or "Uncategorized". */
export function scopeName(cat, categories) {
  if (cat == null) return null;
  if (cat === "none") return "Uncategorized";
  return categories.find((c) => c.id === cat)?.name ?? null;
}

/** cat: null = everything, "none" = uncategorized, or a category id. */
export function filterByCategory(items, cat) {
  if (cat == null) return items;
  if (cat === "none") return items.filter((i) => i.category_id == null);
  return items.filter((i) => i.category_id === cat);
}

/**
 * "Category [All ▾]" filter. Counts come from `items`. With hideEmpty, categories with
 * nothing on the list are left out (the share page). Calls onChange(null | "none" | id).
 */
export function categoryFilter(categories, items, onChange, { initial = null, hideEmpty = false } = {}) {
  const count = (id) => items.filter((i) => i.category_id === id).length;
  const uncategorized = items.filter((i) => i.category_id == null).length;
  const opts = categories
    .filter((c) => !hideEmpty || count(c.id))
    .map((c) => `<option value="${c.id}" ${initial === c.id ? "selected" : ""}>${esc(c.name)} (${count(c.id)})</option>`)
    .join("");
  const el = document.createElement("div");
  el.className = "budget-field cat-field";
  el.innerHTML = `
    <label for="cat-filter">Category</label>
    <select id="cat-filter">
      <option value="">All (${items.length})</option>
      ${opts}
      ${uncategorized ? `<option value="none" ${initial === "none" ? "selected" : ""}>Uncategorized (${uncategorized})</option>` : ""}
    </select>`;
  $("select", el).addEventListener("change", (e) => {
    const v = e.target.value;
    onChange(v === "" ? null : v === "none" ? "none" : Number(v));
  });
  return el;
}
