// Public, read-only view of the ranked list(s), laid out as a path.
// The budget field lets a buyer see what's in their range without losing the ranking.

import {
  $, esc, api, toast, penny, priceHtml, linksHtml, ageBadge, pathHtml, drawPaths, keepPathsDrawn, budgetField, openDetail, onCardOpen,
  isPhone, forScreen, filterButtonHtml, wireFilterButton, showFilterCount,
  pendingTag, thumbHtml,
  categoryOf, categoryTag, categoryFilter, scopeToCategory, scopeName,
} from "/common.js";

$("#mascot").innerHTML = penny();
const view = $("#view");
const token = location.pathname.split("/").pop();

const NAMES = { all: "The list", need: "Needs", want: "Wants" };
const BLURB = {
  all: "Ranked by how much they want each thing. Start from the top.",
  need: "Things that fill a real gap.",
  want: "Fun stuff. Ranked, of course.",
};

let data = null;
let budget = null;
let category = null;

const card = (i) => `
  <div>
    ${thumbHtml(i)}
    <div class="item-title">${esc(i.title)}</div>
    ${i.description ? `<div class="item-desc clamp">${esc(i.description)}</div>` : ""}
    <div class="item-meta">${pendingTag(i)} ${ageBadge(i)} ${data.scope ? "" : categoryTag(i, data.categories)} ${priceHtml(i)} ${linksHtml(i)}</div>
  </div>`;

function renderPaths() {
  const box = $("#paths");
  showFilterCount(category, budget);
  const names = data.split ? ["need", "want"] : ["all"];
  box.className = `columns ${data.split ? "split" : ""}`;
  box.innerHTML = names.map((n) => {
    const items = scopeToCategory(data.lists[n], category);
    return `
    <section>
      <div class="list-title"><h2>${data.scope && !data.split ? esc(data.scope.name) : NAMES[n]}</h2>${data.split ? `<span class="pill ${n}">${items.length}</span>` : ""}</div>
      <p class="muted wide-only" style="margin:0 4px 4px">${data.scope && !data.split ? "Ranked by how much they want each thing. Start from the top." : BLURB[n]}</p>
      <ol class="path">${pathHtml(items, budget, card, category == null ? "Nothing here right now." : "Nothing in this category.")}</ol>
    </section>`;
  }).join("");
  drawPaths(box);
}

keepPathsDrawn(() => data != null);

// --- RSVP --------------------------------------------------------------------------
// Visitors don't have accounts. RSVPing gives back a key, kept in this browser, which is
// what lets the same visitor take it back. Other visitors and the owner only see "pending".

const MINE = "ml-rsvps";      // { [itemId]: { key, name } }
const NAME = "ml-rsvp-name";  // last name typed, to prefill next time
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const myRsvp = (id) => store.get(MINE, {})[id] || null;
function setMyRsvp(id, v) {
  const all = store.get(MINE, {});
  if (v) all[id] = v; else delete all[id];
  store.set(MINE, all);
}
const rsvpUrl = (id) => `/api/share/${encodeURIComponent(token)}/items/${id}/rsvp`;

function rsvpHtml(item, { asking = false } = {}) {
  const mine = item.pending ? myRsvp(item.id) : null;
  if (mine) return `
    <div class="rsvp-notice mine">
      <span class="pending-tag">⏳ Pending</span>
      <span>You're getting this, as <b>${esc(mine.name)}</b>.</span>
      <span class="spacer"></span>
      <button class="btn small ghost" data-r="cancel">Cancel my RSVP</button>
    </div>`;
  if (item.pending) return `
    <div class="rsvp-notice">
      <span class="pending-tag">⏳ Pending</span>
      <span>Someone has already said they'll get this.</span>
    </div>`;
  if (asking) return `
    <form class="rsvp-form" data-r="form">
      <label for="rsvp-name">Your name, so they know who it's from later</label>
      <div class="rsvp-row">
        <input id="rsvp-name" name="name" maxlength="60" autocomplete="name" required value="${esc(store.get(NAME, ""))}">
        <button type="button" class="btn ghost small" data-r="back">Cancel</button>
        <button type="submit" class="btn gold">RSVP</button>
      </div>
      <p class="hint">Others will see it as pending. Your name stays hidden unless they choose to look.</p>
    </form>`;
  return `
    <div class="rsvp-cta">
      <span class="muted">Getting this for them? Let others know so nobody doubles up.</span>
      <button class="btn gold" data-r="ask">🎁 I'll get this · RSVP</button>
    </div>`;
}

/** Wire up the RSVP box in an open detail view. Re-draws itself (and the path) on change. */
function wireRsvp(d, item) {
  const box = $(".rsvp-box", d.el);
  const draw = (opts) => {
    box.innerHTML = rsvpHtml(item, opts);
    $("#rsvp-name", box)?.focus();
  };
  const set = (pending) => {
    for (const l of Object.values(data.lists)) for (const i of l) if (i.id === item.id) i.pending = pending;
    item.pending = pending;
    renderPaths();
    draw();
  };
  box.addEventListener("click", async (e) => {
    const r = e.target.closest("button[data-r]")?.dataset.r;
    if (r === "ask") draw({ asking: true });
    else if (r === "back") draw();
    else if (r === "cancel") {
      const mine = myRsvp(item.id);
      try {
        await api(rsvpUrl(item.id), { method: "DELETE", body: { key: mine?.key || "" } });
        setMyRsvp(item.id, null);
        set(false);
        toast("RSVP cancelled");
      } catch (err) { toast(err.message, true); }
    }
  });
  box.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = $("#rsvp-name", e.target).value.trim().replace(/\s+/g, " ");
    if (!name) return;
    const btn = $("button[type=submit]", e.target);
    btn.disabled = true;
    try {
      const { key } = await api(rsvpUrl(item.id), { method: "POST", body: { name } });
      store.set(NAME, name);
      setMyRsvp(item.id, { key, name, token });
      set(true);
      toast(isPhone() ? "RSVP saved" : "You're down for it. Thanks!");
    } catch (err) {
      toast(err.message, true);
      if (err.status === 409) set(true); // someone beat them to it
      else btn.disabled = false;
    }
  });
}

api(`/api/share/${encodeURIComponent(token)}`)
  .then((d) => {
    data = d;
    // Forget RSVPs this browser made that are over: the item is no longer pending, or no
    // longer on the list (bought, removed, deleted). "Not on the list" is only judged for
    // RSVPs made through this same link: a category link doesn't show the rest of the list,
    // so it can't tell whether an RSVP made through another link is still live.
    const shown = new Map(Object.values(d.lists).flat().map((i) => [String(i.id), i]));
    for (const [id, r] of Object.entries(store.get(MINE, {}))) {
      const it = shown.get(id);
      if (it ? !it.pending : r.token === token) setMyRsvp(id, null);
    }
    if (d.scope) document.title = `${d.scope.name} · a ranked wishlist · Moneyline`;
    view.innerHTML = `
      <div class="panel">
        ${d.scope ? `<div class="scope-banner"><span class="cat-tag" style="--c:${esc(d.scope.color)}">${esc(d.scope.name)}</span>
          <span class="muted">Just this part of their wishlist</span></div>` : ""}
        <div class="panel-head">
          ${filterButtonHtml}
          <div class="filters" id="filters">
          <div id="cat-slot"></div>
          <div id="budget-slot"></div>
          <span class="muted">${d.scope ? "Type" : "Pick a category, or type"} what you'd like to spend: the things that fit move to the top, still in order.</span>
          </div>
        </div>
        <div id="paths"></div>
      </div>`;
    const all = Object.values(d.lists).flat();
    if (!d.scope && d.categories.some((c) => all.some((i) => i.category_id === c.id))) {
      $("#cat-slot").replaceWith(categoryFilter(d.categories, all, (c) => { category = c; renderPaths(); }, { hideEmpty: true }));
    } else $("#cat-slot").remove();
    $("#budget-slot").replaceWith(budgetField((b) => { budget = b; renderPaths(); }));
    wireFilterButton(view);
    onCardOpen($("#paths"), (id, from) => {
      const item = Object.values(data.lists).flatMap((l) => scopeToCategory(l, category)).find((i) => i.id === id);
      if (!item) return;
      const opts = data.scope
        ? { split: data.split, scope: data.scope.name } // ranks are already within the category
        : { split: data.split, category: categoryOf(item, data.categories), scope: scopeName(category, data.categories) };
      // The RSVP button lives only here, in the opened card, not on the path.
      const d = openDetail(item, from, { ...opts, footer: `<div class="modal-foot rsvp-box">${rsvpHtml(item)}</div>` });
      wireRsvp(d, item);
    });
    renderPaths();
  })
  .catch((e) => {
    view.innerHTML = `<div class="panel empty">${penny("big")}<h2>${forScreen("Hmm.", "Couldn't open this list")}</h2><p>${esc(e.message)}</p></div>`;
  });
