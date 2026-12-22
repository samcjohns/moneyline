// Public, read-only view of the ranked list(s), laid out as a path.
// The budget field lets a buyer see what's in their range without losing the ranking.

import {
  $, esc, api, penny, priceHtml, linksHtml, ageBadge, pathHtml, drawPaths, keepPathsDrawn, budgetField, openDetail, onCardOpen,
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
    <div class="item-title">${esc(i.title)}</div>
    ${i.description ? `<div class="item-desc clamp">${esc(i.description)}</div>` : ""}
    <div class="item-meta">${ageBadge(i)} ${data.scope ? "" : categoryTag(i, data.categories)} ${priceHtml(i)} ${linksHtml(i)}</div>
  </div>`;

function renderPaths() {
  const box = $("#paths");
  const names = data.split ? ["need", "want"] : ["all"];
  box.className = `columns ${data.split ? "split" : ""}`;
  box.innerHTML = names.map((n) => {
    const items = scopeToCategory(data.lists[n], category);
    return `
    <section>
      <div class="list-title"><h2>${data.scope && !data.split ? esc(data.scope.name) : NAMES[n]}</h2>${data.split ? `<span class="pill ${n}">${items.length}</span>` : ""}</div>
      <p class="muted" style="margin:0 4px 4px">${data.scope && !data.split ? "Ranked by how much they want each thing. Start from the top." : BLURB[n]}</p>
      <ol class="path">${pathHtml(items, budget, card, category == null ? "Nothing here right now." : "Nothing in this category.")}</ol>
    </section>`;
  }).join("");
  drawPaths(box);
}

keepPathsDrawn(() => data != null);

api(`/api/share/${encodeURIComponent(token)}`)
  .then((d) => {
    data = d;
    if (d.scope) document.title = `${d.scope.name} · a ranked wishlist · Moneyline`;
    view.innerHTML = `
      <div class="panel">
        ${d.scope ? `<div class="scope-banner"><span class="cat-tag" style="--c:${esc(d.scope.color)}">${esc(d.scope.name)}</span>
          <span class="muted">Just this part of their wishlist</span></div>` : ""}
        <div class="panel-head">
          <div id="cat-slot"></div>
          <div id="budget-slot"></div>
          <span class="muted">${d.scope ? "Type" : "Pick a category, or type"} what you'd like to spend: the things that fit move to the top, still in order.</span>
        </div>
        <div id="paths"></div>
      </div>`;
    const all = Object.values(d.lists).flat();
    if (!d.scope && d.categories.some((c) => all.some((i) => i.category_id === c.id))) {
      $("#cat-slot").replaceWith(categoryFilter(d.categories, all, (c) => { category = c; renderPaths(); }, { hideEmpty: true }));
    } else $("#cat-slot").remove();
    $("#budget-slot").replaceWith(budgetField((b) => { budget = b; renderPaths(); }));
    onCardOpen($("#paths"), (id, from) => {
      const item = Object.values(data.lists).flatMap((l) => scopeToCategory(l, category)).find((i) => i.id === id);
      if (!item) return;
      openDetail(item, from, data.scope
        ? { split: data.split, scope: data.scope.name } // ranks are already within the category
        : { split: data.split, category: categoryOf(item, data.categories), scope: scopeName(category, data.categories) });
    });
    renderPaths();
  })
  .catch((e) => {
    view.innerHTML = `<div class="panel empty">${penny("big")}<h2>Hmm.</h2><p>${esc(e.message)}</p></div>`;
  });
