// The demo: a short example list with a step-by-step guide. It runs entirely in this page:
// no account, no API calls, nothing saved. Reloading starts it over.

import {
  $, esc, money, penny, priceHtml, pathHtml, drawPaths, keepPathsDrawn, budgetField, openDetail, onCardOpen,
  confirmSmall, scopeToCategory,
} from "./common.js";

// Penny with her eyes open and shut, swapped every few seconds so she blinks.
const mascot = $("#mascot");
mascot.innerHTML = penny() + penny("hidden", { blink: true });
const calm = matchMedia("(prefers-reduced-motion: reduce)");

function setBlink(shut) {
  const [open, closed] = mascot.children;
  open.classList.toggle("hidden", shut);
  closed.classList.toggle("hidden", !shut);
}
(function blinkLater() {
  setTimeout(() => {
    if (!calm.matches) {
      setBlink(true);
      setTimeout(() => setBlink(false), 160);
    }
    blinkLater();
  }, 2500 + Math.random() * 3000);
})();

/** One bounce, whenever Penny says something new. */
function bounce() {
  if (calm.matches) return;
  mascot.animate(
    [
      { transform: "translateY(0)", easing: "cubic-bezier(.2, .6, .4, 1)" },
      { transform: "translateY(-22px)", offset: 0.4, easing: "cubic-bezier(.6, 0, .8, .4)" },
      { transform: "translateY(0)", offset: 0.75 },
      { transform: "translateY(-5px)", offset: 0.88 },
      { transform: "translateY(0)" },
    ],
    { duration: 550 },
  );
}

const stage = $("#stage");

const STEPS = 8;
const KITCHEN = 1; // the example category
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 19).replace("T", " ");

let nextId = 1;
const makeItem = (title, price, description, days, category_id = null) => ({
  id: nextId++, list: "all", title, description, price, effective_price: price,
  category_id, links: [], image_url: null, pending: false, created_at: daysAgo(days),
});

let items = [
  makeItem("Running shoes", 120, "Size 10. The old pair has a hole in it.", 45),
  makeItem("Noise-cancelling headphones", 250, "For the train and the office.", 62),
  makeItem("Cast iron skillet", 35, "12 inch.", 12, KITCHEN),
  makeItem("Board game", 45, "Something for four players.", 20),
  makeItem("Espresso machine", 480, "One day.", 33, KITCHEN),
];
const ranked = () => items.map((it, rank) => ({ ...it, rank }));

/** Penny's speech bubble, with `buttons` ([label, onClick] pairs, the last one gold) under it. */
function setGuide(step, title, text, buttons = []) {
  $("#say").innerHTML = `
    <div class="bubble-head"><h2>${esc(title)}</h2><span class="step">Step ${step} of ${STEPS}</span></div>
    <p>${esc(text)}</p>`;
  const row = $("#buttons");
  row.replaceChildren(...buttons.map(([label, onClick], k) => {
    const b = document.createElement("button");
    b.className = `btn ${k === buttons.length - 1 ? "gold" : "ghost"}`;
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }));
  row.classList.toggle("hidden", !buttons.length);
  window.scrollTo(0, 0);
  bounce();
}

function showList({ withBudget = false } = {}) {
  stage.innerHTML = `
    <div class="panel-head"><h2>Example wishlist</h2><span class="muted">${items.length} ranked</span>
      <span class="spacer"></span><span id="budget-slot"></span></div>
    <ol class="path"></ol>`;
  const path = $(".path", stage);
  const draw = (budget = null) => { path.innerHTML = pathHtml(ranked(), budget); drawPaths(stage); };
  if (withBudget) $("#budget-slot").replaceWith(budgetField(draw));
  onCardOpen(path, (id, card) => openDetail(ranked().find((i) => i.id === id), card));
  draw();
}

// --- The steps ------------------------------------------------------------------------

function stepLook() {
  setGuide(1, "This is a wishlist",
    "It's in strict order: #1 is wanted the most. Click any item to see its details.",
    [["Next: add an item", stepAdd]]);
  showList();
}

function stepAdd() {
  setGuide(2, "Add something you want", "Use this example, or type something of your own. You don't pick its rank: that comes next.");
  stage.innerHTML = `
    <form>
      <div class="row">
        <div class="field"><label for="d-title">Title</label>
          <input id="d-title" name="title" maxlength="200" required value="Rain jacket"></div>
        <div class="field"><label for="d-price">Price</label>
          <input id="d-price" name="price" type="number" min="0" step="0.01" value="90"></div>
      </div>
      <div class="modal-foot"><button class="btn gold" type="submit">Rank it →</button></div>
    </form>`;
  const form = $("form", stage);
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const title = form.elements.title.value.trim();
    if (!title) return;
    const price = form.elements.price.value;
    stepCompare(makeItem(title, price === "" ? null : Number(price), "", 0));
  });
}

/** Same binary search as the real app: each answer halves the places the item could go. */
function stepCompare(item) {
  let lo = 0;
  let hi = items.length;
  setGuide(3, "More or less?", "Answer a few quick questions, and your item lands in exactly the right spot.");
  const card = (it, tag, cls = "") => `
    <div class="vs-card ${cls}">
      <div class="tag">${esc(tag)}</div>
      <div class="item-title">${esc(it.title)}</div>
      <div class="item-meta">${priceHtml(it)}</div>
    </div>`;
  function ask() {
    if (lo >= hi) {
      items.splice(lo, 0, item);
      return stepBudget(item, lo + 1);
    }
    const mid = (lo + hi) >> 1;
    const other = items[mid];
    stage.innerHTML = `
      <div class="question">Do you want <em>${esc(item.title)}</em> more or less than <strong>${esc(other.title)}</strong>?</div>
      <div class="versus">
        ${card(item, "this item", "new")}
        <div class="vs">VS</div>
        ${card(other, `currently #${mid + 1}`)}
      </div>
      <div class="answer-row">
        <button class="btn huge gold" id="more">More</button>
        <button class="btn huge" id="less">Less</button>
      </div>`;
    $("#more").addEventListener("click", () => { hi = mid; ask(); });
    $("#less").addEventListener("click", () => { lo = mid + 1; ask(); });
  }
  ask();
}

function stepBudget(item, rank) {
  setGuide(4, `${item.title} is #${rank}`,
    "Now type a budget, like 100: everything that costs that much or less moves to the top, still in order.",
    [["Next: stats", stepStats]]);
  showList({ withBudget: true });
}

const sum = (list) => list.reduce((s, i) => s + (i.effective_price ?? 0), 0);
const tile = (k, v, s) => `<div class="stat"><div class="k">${esc(k)}</div><div class="v">${esc(v)}</div><div class="s">${esc(s)}</div></div>`;

/** The Stats page's budget answers, in small: rank order vs. the best combination. */
function stepStats() {
  setGuide(5, "What can you afford?",
    "The Stats page compares two ways to spend your money: straight down the list until something doesn't fit, "
    + "or the best mix of items for the price. Try changing the amount. "
    + "The real page also has totals, a cost chart, value per dollar and spending by category.",
    [["Next: sharing", stepShare]]);
  stage.innerHTML = `
    <div class="panel-head"><h2>Stats</h2><span class="spacer"></span><span id="budget-slot"></span></div>
    <div id="stats"></div>`;
  const list = ranked();
  const draw = (budget) => {
    if (budget == null) {
      $("#stats").innerHTML = `<p class="muted">Type an amount to see how far it gets you.</p>`;
      return;
    }
    let left = budget;
    const stop = list.findIndex((i) => (left -= i.effective_price ?? 0) < 0);
    const inOrder = stop < 0 ? list : list.slice(0, stop);
    // Only a handful of items, so just try every combination. Higher ranks score more.
    const priced = list.filter((i) => i.effective_price != null);
    let best = [];
    let bestScore = 0;
    for (let mask = 1; mask < 1 << priced.length; mask++) {
      const set = priced.filter((_, k) => mask & (1 << k));
      const score = set.reduce((s, i) => s + list.length - i.rank, 0);
      if (score > bestScore && sum(set) <= budget) { best = set; bestScore = score; }
    }
    const names = (set) => set.map((i) => `#${i.rank + 1} ${i.title}`).join(", ") || "Nothing fits";
    $("#stats").innerHTML = `<div class="stat-grid">
      ${tile("Buying in rank order", money(sum(inOrder)), names(inOrder))}
      ${tile("Best set for the money", money(sum(best)), names(best))}
      ${tile("Whole list", money(sum(list)), `${list.length} items`)}
    </div>`;
  };
  $("#budget-slot").replaceWith(budgetField(draw, 300));
  draw(300);
}

const seg = (name, options) => `<div class="seg">${options.map(([value, label], k) =>
  `<label><input type="radio" name="${name}" value="${value}" ${k ? "" : "checked"}><span class="need">${label}</span></label>`).join("")}</div>`;

function stepShare() {
  setGuide(6, "Who can see your list?",
    "Lists start out private: nobody can look yours up. Either way, you can send people a link, which lets them look but not "
    + "change anything. Try the options below.",
    [["Next: RSVPs", stepRsvp]]);
  stage.innerHTML = `
    <h2>Finding your list</h2>
    <p>${seg("access", [["private", "Private"], ["public", "Public"]])}</p>
    <p class="muted" id="access-note"></p>
    <h2 class="share-sub">Sending a link</h2>
    <p>${seg("link", [["all", "Whole list"], ["kitchen", "Just Kitchen"]])}</p>
    <p class="muted" id="link-note"></p>
    <ol class="path"></ol>`;
  const draw = () => {
    const isPublic = $("[name=access]:checked", stage).value === "public";
    const kitchen = $("[name=link]:checked", stage).value === "kitchen";
    $("#access-note").textContent = isPublic
      ? "Anyone who knows your phone number and full name can find your whole list from the home page. No link needed."
      : "Your list can't be found from the home page. Only people you send a link to can see it.";
    $("#link-note").textContent = kitchen
      ? "People with this link see only this category, numbered from #1. The rest of your list stays hidden. Good for a gift registry."
      : "People with this link see everything on your list. You can replace a link at any time, and the old one stops working.";
    $(".path", stage).innerHTML = pathHtml(scopeToCategory(ranked(), kitchen ? KITCHEN : null), null);
    drawPaths(stage);
  };
  stage.querySelectorAll(".seg input").forEach((i) => i.addEventListener("change", draw));
  draw();
}

let gift = null; // { item, name }: the item RSVP'd in this demo, and who by

function rsvp(item, name) {
  item.pending = true;
  gift = { item, name };
}

function stepRsvp() {
  setGuide(7, "Now you're the gift-giver",
    "Say a friend sent you this list. Click something you'd like to get them, then RSVP. You don't need an account.",
    [["Next: history", stepHistory]]);
  showList();
  const path = $(".path", stage).cloneNode(true); // drops showList's click handler
  $(".path", stage).replaceWith(path);
  onCardOpen(path, (id, card) => {
    const item = items.find((i) => i.id === id);
    const d = openDetail(ranked().find((i) => i.id === id), card, {
      footer: gift ? "" : `
        <form class="modal-foot rsvp-box">
          <label for="d-name">Your name, so they know who it's from later</label>
          <div class="rsvp-row">
            <input id="d-name" maxlength="60" required value="Alex">
            <button type="submit" class="btn gold">🎁 I'll get this · RSVP</button>
          </div>
        </form>`,
    });
    $("form", d.el)?.addEventListener("submit", (e) => {
      e.preventDefault();
      const name = $("#d-name").value.trim();
      if (!name) return;
      rsvp(item, name);
      d.close();
      path.innerHTML = pathHtml(ranked(), null);
      drawPaths(stage);
      setGuide(7, "It's pending!",
        "Everyone with the link now sees that it's taken, so nobody buys it twice. The list's owner sees that too, but not who it's from. "
        + "Changed your mind? You can cancel from the same browser.",
        [["Next: history", stepHistory]]);
    });
  });
}

function stepHistory() {
  if (!gift) rsvp(items[0], "Alex"); // they skipped the RSVP
  items = items.filter((i) => i !== gift.item);
  setGuide(8, "You got it!",
    `Back to your own list. Say ${gift.item.title} has arrived and you pressed "Got it!". It moves to History, along with anything else you `
    + "bought or removed, and you can put things back from there. Want to know who it's from? Reveal the buyer.",
    [["Start over", () => location.reload()], ["Make your own list", () => (location.href = "/")]]);
  const past = [
    { ...gift.item, status: "purchased", days: 0 },
    { ...makeItem("Desk lamp", 40, "", 90), status: "purchased", days: 34 },
    { ...makeItem("Drone", 300, "", 90), status: "removed", days: 50 },
  ];
  const bought = past.filter((i) => i.status === "purchased");
  stage.innerHTML = `
    <div class="panel-head"><h2>History</h2><span class="spacer"></span>
      <span class="muted">${bought.length} bought · ${money(sum(bought))} spent</span></div>
    <ol class="items">${past.map((i) => `
      <li class="item">
        <span class="pill ${i.status}">${i.status === "purchased" ? "got it" : "removed"}</span>
        <div><div class="item-title">${esc(i.title)}</div>
          <div class="item-meta">${i.pending ? `<span class="pending-tag">🎁 RSVP'd</span>` : ""}
            ${priceHtml(i)} <span class="muted">· ${daysAgo(i.days).slice(0, 10)}</span></div></div>
        ${i.pending ? `<div class="item-actions"><button class="btn small ghost" id="reveal">🙈 Buyer hidden</button></div>` : ""}
      </li>`).join("")}</ol>`;
  $("#reveal").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    if (!(await confirmSmall("Reveal buyer?", { yes: "Reveal" }))) return;
    const el = document.createElement("span");
    el.innerHTML = `Buyer: <b>${esc(gift.name)}</b>`;
    btn.replaceWith(el);
  });
}

keepPathsDrawn();
stepLook();
