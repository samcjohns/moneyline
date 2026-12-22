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
const PENNY_COLORS = { k: "#3a2200", g: "#e09b00", y: "#ffc93c", w: "#fff3b0", e: "#1a1030", p: "#ff6fa8", m: "#7a1f48" };

export function penny(cls = "") {
  let rects = "";
  PENNY.forEach((row, y) =>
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
  return item.links
    .map((l) => `<a class="chip" href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">${esc(linkLabel(l))}${l.price != null ? " · " + money(l.price) : ""}</a>`)
    .join("");
}

export function rankBadge(rank) {
  const n = rank + 1;
  return `<div class="rank ${n <= 3 ? "r" + n : ""}">${n}</div>`;
}

/** First line of a description, for compact views. */
export const firstLine = (s) => (s || "").split("\n")[0];
