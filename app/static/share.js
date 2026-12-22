// Public, read-only view of the ranked list(s).

import { $, esc, api, penny, priceHtml, linksHtml, rankBadge } from "/common.js";

$("#mascot").innerHTML = penny();
const view = $("#view");
const token = location.pathname.split("/").pop();

const NAMES = { all: "The list", need: "Needs", want: "Wants" };
const BLURB = {
  all: "Ranked by how much they want each thing. Start from the top.",
  need: "Things that fill a real gap.",
  want: "Fun stuff. Ranked, of course.",
};

function column(name, items, split) {
  return `
    <section>
      <div class="list-title"><h2>${NAMES[name]}</h2>${split ? `<span class="pill ${name}">${items.length}</span>` : ""}</div>
      <p class="muted" style="margin:0 4px 12px">${BLURB[name]}</p>
      <ol class="items">${items.length ? items.map((i) => `
        <li class="item" style="grid-template-columns:auto 1fr">
          ${rankBadge(i.rank)}
          <div>
            <div class="item-title">${esc(i.title)}</div>
            ${i.description ? `<div class="item-desc">${esc(i.description)}</div>` : ""}
            <div class="item-meta">${priceHtml(i)} ${linksHtml(i)}</div>
          </div>
        </li>`).join("") : `<li class="empty">Nothing here right now.</li>`}</ol>
    </section>`;
}

api(`/api/share/${encodeURIComponent(token)}`)
  .then((d) => {
    const names = d.split ? ["need", "want"] : ["all"];
    view.innerHTML = `
      <div class="panel">
        <div class="columns ${d.split ? "split" : ""}">${names.map((n) => column(n, d.lists[n], d.split)).join("")}</div>
      </div>`;
  })
  .catch((e) => {
    view.innerHTML = `<div class="panel empty">${penny("big")}<h2>Hmm.</h2><p>${esc(e.message)}</p></div>`;
  });
