// The wishlist page: a 25-slot bento board you fill, today's shop beside it, and every store skin a
// keystroke away (name, gun, skin line, rarity, any word order, accents ignored), grouped by skin
// line + rarity. Tap a result and its art flies into its slot. Plain JavaScript, no build step; the
// server is src/web.ts.

import { mountStatsChart } from "/stats-chart.js";

const RARITY = ["ultra", "exclusive", "premium", "deluxe", "select"];
const MAX_TILES = 160;
const SESSION = "daily-drip.session";
const DAY = 86_400_000;

const $ = (sel, root = document) => root.querySelector(sel);
const svg = (body, cls = "i") => `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
// Lucide geometry: stroke 1.75 at 20px, 2 at 16px.
const ICON = {
  heart: (cls) => svg('<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>', `${cls} mark`),
  search: () => svg('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  close: (cls = "i s") => svg('<path d="M18 6 6 18M6 6l12 12"/>', cls),
  plus: () => svg('<path d="M12 5v14M5 12h14"/>', "i plus"),
  play: () => svg('<polygon points="6 3 20 12 6 21 6 3"/>', "i"),
  sound: () => svg('<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><path d="M16 9a5 5 0 0 1 0 6"/><path d="M19.4 18.4a9 9 0 0 0 0-12.8"/>', "i s"),
  mute: () => svg('<path d="M11 4.7a.7.7 0 0 0-1.2-.5L6.4 7.6A1.4 1.4 0 0 1 5.4 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.4a1.4 1.4 0 0 1 1 .4l3.4 3.4a.7.7 0 0 0 1.2-.5z"/><path d="m22 9-6 6M16 9l6 6"/>', "i s"),
  prev: () => svg('<path d="m15 18-6-6 6-6"/>', "i s"),
  next: () => svg('<path d="m9 18 6-6-6-6"/>', "i s"),
  // The section tabs: wishlist (heart), collection (gem), shops (bag), stats (bars), agents (a helmeted head), settings (sliders).
  wishlist: () => svg('<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/>', "i s"),
  collection: () => svg('<path d="M6 3h12l4 6-10 12L2 9Z"/><path d="M11 3 8 9l4 12 4-12-3-6"/><path d="M2 9h20"/>', "i s"),
  shops: () => svg('<path d="M6 2 3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4Z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>', "i s"),
  stats: () => svg('<path d="M3 3v18h18"/><path d="M8 17v-5M13 17V8M18 17v-9"/>', "i s"),
  agents: () => svg('<path d="M12 2a6 6 0 0 0-6 6v3l2 3h8l2-3V8a6 6 0 0 0-6-6Z"/><path d="M8.5 9.5h7"/><path d="M5 22a7 7 0 0 1 14 0"/>', "i s"),
  settings: () => svg('<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>', "i s"),
  eye: () => svg('<path d="M2.06 12.35a1 1 0 0 1 0-.7 10.75 10.75 0 0 1 19.88 0 1 1 0 0 1 0 .7 10.75 10.75 0 0 1-19.88 0"/><circle cx="12" cy="12" r="3"/>', "i s"),
};

const app = $("#app");
let T = {};
let skins = [];
let byName = new Map();
let state = { entries: [], today: [], offers: [], night: null, owned: null, max: 25 };
const SECTIONS = ["wishlist", "collection", "shops", "stats", "agents", "settings"];
let section = "wishlist";
const cache = {};
let statsWho = "all";
let session = null;
let query = "";

const fill = (text, values) => String(text ?? "").replace(/\{(\w+)\}/g, (m, k) => (k in values ? String(values[k]) : m));
const fold = (s) => String(s ?? "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rarityRank = (r) => {
  const i = RARITY.findIndex((x) => fold(r).startsWith(x));
  return i < 0 ? RARITY.length : i;
};
const two = (n) => String(n).padStart(2, "0");
const rc = (s) => (s?.c ? `--rc:#${s.c}` : "");
/** A card in its skin's own colours (worked out on the server): CSS variables, and whether its fill needs light ink. */
function paint(s) {
  const p = s?.p;
  if (!p?.length) return { style: "", cls: "" };
  const [a, b = a, c = b] = p;
  const lum = (hex) => { const n = parseInt(hex, 16); const ch = [n >> 16, (n >> 8) & 255, n & 255].map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]; };
  const avg = (lum(a) + lum(b)) / 2;
  return { style: `--s1:#${a};--s2:#${b};--s3:#${c};`, cls: avg < 0.2 ? "ink-light" : "" };
}
/** A label that rolls up on hover (Enhalation): the text, and a copy waiting below it. */
const roll = (label) => `<span class="roll" data-t="${esc(label)}"><span>${esc(label)}</span></span>`;
let justAdded = null;

let toastTimer = 0;
function toast(text, bad = false) {
  const el = $("#toast");
  el.textContent = text;
  el.className = "toast";
  void el.offsetWidth;
  el.className = `toast on${bad ? " bad" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = "toast"), 2400);
}

function center(text) {
  app.className = "center";
  app.innerHTML = `<div class="panel">${esc(text)}</div>`;
}

async function api(path, init = {}) {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(session ? { authorization: `Bearer ${session}` } : {}), ...(init.headers ?? {}) } });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) {
    if (session) localStorage.removeItem(SESSION);
    throw Object.assign(new Error(body.message || T.actExpired), { fatal: true });
  }
  if (res.status === 403) throw Object.assign(new Error(body.message || T.actNotLinked), { fatal: true });
  if (!res.ok && !body.entries) throw new Error(body.error || `HTTP ${res.status}`);
  return { ok: res.ok, body };
}

// ---------- the wishlist's shape ----------

const isExact = (entry) => byName.has(fold(entry));
const patterns = () => state.entries.filter((e) => !isExact(e));
const exactSet = () => new Set(state.entries.filter(isExact).map(fold));
const todaySet = () => new Set(state.today.map(fold));
const ownedSet = () => new Set((state.owned ?? []).map(fold));
const vpOf = (name) => state.offers.find((o) => fold(o.name) === fold(name))?.vp ?? null;

function markOf(skin, exact, pats) {
  if (exact.has(fold(skin.n))) return "mine";
  const name = fold(skin.n);
  return pats.some((p) => name.includes(fold(p))) ? "covered" : "";
}

// ---------- search ----------

function search(q) {
  const tokens = fold(q).split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const whole = fold(q).trim();
  const out = [];
  for (const s of skins) {
    const name = fold(s.n);
    const hay = `${name} ${fold(s.w)} ${fold(s.l)} ${fold(s.r)}`;
    if (!tokens.every((t) => hay.includes(t))) continue;
    const words = name.split(/\s+/);
    const score = name.startsWith(whole) ? 0 : tokens.every((t) => words.some((w) => w.startsWith(t))) ? 1 : tokens.every((t) => name.includes(t)) ? 2 : 3;
    out.push({ s, score });
  }
  return out.sort((a, b) => a.score - b.score);
}

/** Skin line + rarity groups (a line's knife can be rarer than its guns): best match, then rarest. */
function grouped(list) {
  const groups = new Map();
  for (const { s, score } of list) {
    const line = s.l ?? s.n;
    const key = `${line}|${s.r ?? ""}`;
    const g = groups.get(key) ?? { line, skin: s, score, skins: [] };
    g.score = Math.min(g.score, score);
    g.skins.push(s);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => a.score - b.score || rarityRank(a.skin.r) - rarityRank(b.skin.r) || a.line.localeCompare(b.line));
}

// ---------- drawing ----------

let cascade = 0;
function tile(s, mark, hit, cls = "", vp = null) {
  const owned = ownedSet().has(fold(s.n));
  const just = justAdded && fold(justAdded) === fold(s.n) ? "just" : "";
  const pt = paint(s);
  return `<div class="tile ${mark} ${hit ? "hit" : ""} ${owned ? "owned" : ""} ${just} ${pt.cls} ${cls}" style="--i:${cascade++};${pt.style}">
    <button class="open" data-open="${esc(s.n)}" aria-label="${esc(s.n)}"></button>
    <button class="heart" data-skin="${esc(s.n)}" aria-pressed="${mark === "mine"}" aria-label="${esc(mark === "mine" ? T.stageOn : T.stageAdd)}">${ICON.heart("i s")}</button>
    <span class="art" aria-hidden="true">${s.i ? `<img loading="lazy" decoding="async" alt="" src="${esc(s.i)}">` : ""}</span>
    <span class="nm">${esc(s.n)}</span>
    <span class="gn">${esc(s.w)}${vp ? ` · <b class="vp">${vp.toLocaleString()} VP</b>` : ""}</span>
    ${hit ? `<span class="flag">${esc(T.wishInShop)}</span>` : owned ? `<span class="flag own">${esc(T.colOwnedMark)}</span>` : ""}
  </div>`;
}

/** The finder's results; the console's suggestions (the spread's left column) follow in render(). */
function renderResults() {
  requestAnimationFrame(repage);
  $(".clear")?.classList.toggle("on", query.length > 0);
  resultsInto($("#results"), query.trim(), "results");
}

/** "Complete the set" in the spread's left column: the finder's empty state, always showing there. */
function renderSuggest() {
  const box = $("#suggest");
  if (!box || !box.offsetParent) return;
  resultsInto(box, "", "suggest");
  requestAnimationFrame(repage);
}

function resultsInto(box, q, key) {
  if (!box) return;
  const exact = exactSet();
  const pats = patterns();
  const today = todaySet();
  box.hidden = false;
  cascade = 0;
  if (!q) {
    // Nothing typed: complete the sets already started, or (an empty list) the rarest skins.
    const lines = new Set([...state.entries.filter(isExact).map((e) => byName.get(fold(e))?.l), ...skins.filter((s) => pats.some((p) => fold(s.n).includes(fold(p)))).map((s) => s.l)].filter(Boolean));
    const owned = ownedSet();
    const missing = skins.filter((s) => lines.has(s.l) && markOf(s, exact, pats) === "" && !owned.has(fold(s.n)));
    const pool = missing.length ? missing : skins.filter((s) => rarityRank(s.r) === 0);
    const title = missing.length ? T.actSuggest : T.actRarest;
    box.innerHTML = `<div class="rhead"><h2 class="rtitle">${esc(title)}</h2>${pagerHtml(key)}</div><div class="groups" data-paged="${key}">${grouped(pool.slice(0, 90).map((s) => ({ s, score: 0 })))
      .map(
        (g) => `<section class="grp" data-peek="${esc(g.line)}" style="--n:${g.skins.length}"><div class="line"><span class="name">${esc(g.line)}</span>${g.skin.r ? `<span class="chip" style="${rc(g.skin)}">${esc(g.skin.r)}</span>` : ""}</div>
        <div class="tiles">${[...g.skins].sort((a, b) => a.n.localeCompare(b.n)).map((s) => tile(s, "", today.has(fold(s.n)))).join("")}</div></section>`,
      )
      .join("")}</div>`;
    return;
  }
  const found = search(q);
  const inNames = found.filter(({ s }) => fold(s.n).includes(fold(q))).length;
  const canWatch = q.length >= 2 && !state.entries.some((e) => fold(e) === fold(q)) && (inNames > 1 || found.length === 0);
  const watch = canWatch ? `<button class="watch" data-watch="${esc(q)}">${ICON.eye()}${roll(fill(T.actWatch, { q }))}</button>` : "";
  const count = found.length > MAX_TILES ? fill(T.actMoreResults, { shown: MAX_TILES, n: found.length }) : fill(T.actResults, { n: found.length });
  if (!found.length) {
    box.innerHTML = `<div class="rhead"><span>${esc(count)}</span>${watch}</div><div class="none">${esc(fill(T.actNoMatch, { q }))}</div>`;
    return;
  }
  if (key === "results" && q !== lastQuery) pageAt.delete("results");
  if (key === "results") lastQuery = q;
  const groups = grouped(found.slice(0, MAX_TILES));
  box.innerHTML = `<div class="rhead"><span>${esc(count)}</span>${watch}${pagerHtml(key)}</div><div class="groups" data-paged="${key}">${groups
    .map(
      (g) => `<section class="grp" data-peek="${esc(g.line)}" style="--n:${g.skins.length}"><div class="line"><span class="name">${esc(g.line)}</span>${g.skin.r ? `<span class="chip" style="${rc(g.skin)}">${esc(g.skin.r)}</span>` : ""}</div>
      <div class="tiles">${[...g.skins].sort((a, b) => a.n.localeCompare(b.n)).map((s) => tile(s, markOf(s, exact, pats), today.has(fold(s.n)))).join("")}</div></section>`,
    )
    .join("")}</div>`;
}

let lastQuery = "";

function renderToday() {
  const box = $("#today");
  const exact = exactSet();
  const pats = patterns();
  const offers = state.today.map((n) => byName.get(fold(n))).filter(Boolean);
  const body = offers.length
    ? `<div class="offers">${offers.map((s) => tile(s, markOf(s, exact, pats), markOf(s, exact, pats) !== "", "", vpOf(s.n))).join("")}</div>`
    : `<div class="quiet">${esc(T.actNoToday)}</div>`;
  box.innerHTML = `<div class="thead"><h2>${esc(T.actToday)}</h2></div>${body}`;
  tickReset();
}

/** The board: today's hits 2x2 in the warm core, Ultra/Exclusive and watched names 2x1, the rest 1x1, then empty slots to 25. */
function renderBoard() {
  const board = $("#board");
  const today = todaySet();
  const exact = state.entries.filter(isExact).map((e) => byName.get(fold(e)));
  const pats = patterns();
  exact.sort((a, b) => Number(today.has(fold(b.n))) - Number(today.has(fold(a.n))) || rarityRank(a.r) - rarityRank(b.r) || (a.l ?? "").localeCompare(b.l ?? "") || a.n.localeCompare(b.n));
  let n = 0;
  const slots = exact.map((s) => {
    n++;
    const hit = today.has(fold(s.n));
    const size = hit ? "big" : rarityRank(s.r) <= 1 ? "w2" : "";
    const just = justAdded && fold(justAdded) === fold(s.n) ? "just" : "";
    const pt = paint(s);
    return `<div class="slot ${size} ${hit ? "hit" : ""} ${just} ${pt.cls}" style="--i:${n - 1};${pt.style}" data-slot="${esc(s.n)}" data-open="${esc(s.n)}" title="${esc(s.n)}">
      <div class="top"><span class="chip" style="${rc(s)}"><span class="rt">${esc(hit ? T.wishInShop : (s.r ?? ""))}</span></span><span class="no">${two(n)}</span></div>
      <div class="art" aria-hidden="true">${s.i ? `<img alt="" src="${esc(s.i)}">` : ""}</div>
      <div class="nm">${esc(s.n)}</div>
      <div class="gn">${esc(s.l ? `${s.w} · ${s.l}` : s.w)}</div>
      <button class="rm" data-remove="${esc(s.n)}" aria-label="${esc(fill(T.actRemove, { entry: s.n }))}">${ICON.close()}</button>
    </div>`;
  });
  for (const p of pats) {
    n++;
    const matches = skins.filter((s) => fold(s.n).includes(fold(p)));
    // A watched name wears the colours of the first skin it matches that has any.
    const pt = paint(matches.find((m) => m.p?.length));
    slots.push(`<div class="slot w2 pat ${pt.cls}" style="${pt.style}" data-slot="${esc(p)}">
      <div class="top"><span class="chip">${esc(fill(T.actWatchCount, { n: matches.length }))}</span><span class="no">${two(n)}</span></div>
      <div class="word">${esc(p)}</div>
      <div class="strip" aria-hidden="true">${matches.slice(0, 3).map((s) => (s.i ? `<img alt="" loading="lazy" src="${esc(s.i)}">` : "")).join("")}</div>
      <button class="rm" data-remove="${esc(p)}" aria-label="${esc(fill(T.actRemove, { entry: p }))}">${ICON.close()}</button>
    </div>`);
  }
  for (let k = n + 1; k <= state.max; k++) {
    slots.push(`<button class="slot empty" data-empty data-audit-space aria-label="${esc(T.actSearch)}"><span class="no">${two(k)}</span>${ICON.plus()}</button>`);
  }
  board.innerHTML = slots.join("");
  for (const count of document.querySelectorAll(".count")) {
    count.innerHTML = `<b>${two(state.entries.length)}</b>/ ${state.max}`;
    count.classList.toggle("full", state.entries.length >= state.max);
  }
  fitBoard();
}

/** Closes the board into a rectangle: the last open slot stretches across what is left of the bottom
 *  row; a phone shows one row of open slots, not a long run; on the spread the rows grow (up to 1.3x
 *  their width) until the board's bottom meets the other two columns'. Measured, so it follows the
 *  board's own column count at any width. */
function fitBoard() {
  const board = $("#board");
  if (!board || board.hidden) return;
  const all = [...board.children];
  const empties = all.filter((el) => el.matches(".empty"));
  for (const el of empties) { el.style.gridColumn = ""; el.hidden = false; }
  board.style.gridAutoRows = "";
  board.style.removeProperty("--cols");
  const gap = Number.parseFloat(getComputedStyle(board).columnGap) || 0;
  const roomH = () => board.parentElement.getBoundingClientRect().bottom - board.getBoundingClientRect().top;
  if (FIT.matches) {
    // The fewest columns (so the biggest cells) whose square cells still fit the board's height.
    const area = all.reduce((a, el) => a + (el.matches(".big") ? 4 : el.matches(".w2") ? 2 : 1), 0);
    const W = board.clientWidth, H = roomH();
    let c = 3;
    for (; c < 16; c++) { const cw = (W - (c - 1) * gap) / c, r = Math.ceil(area / c); if (r * cw + (r - 1) * gap <= H) break; }
    board.style.setProperty("--cols", String(c));
  }
  const cols = Number.parseInt(getComputedStyle(board).getPropertyValue("--cols")) || 1;
  const colW = (board.clientWidth - (cols - 1) * gap) / cols;
  const lastRow = () => {
    const shown = all.filter((el) => !el.hidden);
    const bottom = Math.max(...shown.map((el) => el.getBoundingClientRect().bottom));
    const row = shown.filter((el) => Math.abs(el.getBoundingClientRect().bottom - bottom) < 2);
    const used = Math.round(row.reduce((w, el) => w + el.getBoundingClientRect().width + gap, 0) / (colW + gap));
    return { row, free: cols - used, bottom };
  };
  if (cols <= 2 && empties.length) {
    // A phone: open slots enough to finish the current row, else one row of two.
    for (const el of empties.slice(2)) el.hidden = true;
    const { row } = lastRow();
    if (row.length === 1 && row[0].matches(".empty") && !empties[1]?.hidden) row[0].hidden = true;
  }
  // Spread the bottom row's leftover over the open slots there, so each stays near the base square. One
  // open slot alone in the last row shares the row above's width instead (when that row is all open).
  const { row, free } = lastRow();
  const spread = (items, width) => items.forEach((el, k) => { const span = Math.floor(width / items.length) + (k < width % items.length ? 1 : 0); el.style.gridColumn = span > 1 ? `span ${span}` : ""; });
  const left = (el) => el.getBoundingClientRect().left;
  const tail = row.sort((a, b) => left(a) - left(b));
  if (free > 0 && tail.every((el) => el.matches(".empty"))) {
    const above = all.filter((el) => !el.hidden && Math.abs(el.getBoundingClientRect().bottom - (tail[0].getBoundingClientRect().top - gap)) < 2);
    if (tail.length === 1 && above.length && above.every((el) => el.matches(".empty")) && above.length + 1 <= cols * 2) {
      const both = [...above.sort((a, b) => left(a) - left(b)), ...tail];
      const first = Math.ceil(both.length / 2);
      spread(both.slice(0, first), cols);
      spread(both.slice(first), cols);
    } else spread(tail, tail.length + free);
  } else if (free > 0 && tail.at(-1)?.matches(".empty")) tail.at(-1).style.gridColumn = `span ${1 + free}`;
  if (FIT.matches) {
    // Then the rows stretch (up to 1.3x their width) until the board's bottom meets the screen's.
    const rows = Math.round((lastRow().bottom - board.getBoundingClientRect().top + gap) / (colW + gap));
    const fit = (roomH() - (rows - 1) * gap) / rows;
    if (rows > 0) board.style.gridAutoRows = `${Math.max(48, Math.min(fit, colW * 1.3))}px`;
  }
}
let fitFrame = 0;
addEventListener("resize", () => { cancelAnimationFrame(fitFrame); fitFrame = requestAnimationFrame(() => { fitBoard(); renderSuggest(); fitRoster(); repage(); }); });

// ---------- pages ----------
// From a laptop up the page is one screen and never scrolls: a list longer than its box (the
// collection, everyone's shops, search results) turns pages. A page holds as many whole items as fit,
// measured, so it follows the window at any size; turning keeps the page across re-renders.
const FIT = matchMedia("(min-width: 1200px) and (min-height: 600px)");
const pageAt = new Map();
const pagerHtml = (key) => `<div class="pager" data-pager="${key}" hidden><button data-turn="-1" aria-label="${esc(T.pagePrev)}">${ICON.prev()}</button><span class="of"></span><button class="ahead" data-turn="1" aria-label="${esc(T.pageNext)}"><span class="peek"></span>${ICON.next()}</button></div>`;

function paginate(box) {
  const items = [...box.children];
  for (const el of items) el.hidden = false;
  box.pages = [items.map((_, i) => i)];
  if (FIT.matches && items.length && box.offsetParent) {
    balanceRows(box);
    const fits = () => box.scrollHeight <= box.clientHeight + 1 && box.scrollWidth <= box.clientWidth + 1;
    const show = (set) => {
      items.forEach((el, i) => (el.hidden = !set.has(i)));
      packOrder(box, set);
    };
    if (!fits()) {
      // First fit: each page takes, in order, every remaining item that still fits, so a line too big for the
      // space left is passed over for a smaller one after it instead of leaving a hole (the empty-space rule).
      const left = items.map((_, i) => i);
      box.pages = [];
      while (left.length) {
        const page = new Set();
        for (const i of left) {
          page.add(i);
          show(page);
          if (!fits() && page.size > 1) page.delete(i);
        }
        box.pages.push([...page].sort((a, b) => a - b));
        for (const i of page) left.splice(left.indexOf(i), 1);
      }
    }
  }
  // Every page's next name is stacked in one cell, so the pager is as wide as the longest one on every
  // page and its buttons never move under the pointer while turning.
  const ctrl = document.querySelector(`[data-pager="${box.dataset.paged}"]`);
  if (ctrl) $(".peek", ctrl).innerHTML = box.pages.slice(1).map((pg, i) => `<span data-p="${i}">${esc(items[pg[0]]?.dataset.peek ?? "")}</span>`).join("");
  turn(box, pageAt.get(box.dataset.paged) ?? 0);
}

/** Grids of tiles inside paged items (a collection line) get columns that divide their tiles evenly: twelve
 *  skins over two rows are 6 + 6, not 9 + 3 with a hole; the tiles grow instead. */
function balanceRows(box) {
  for (const grid of box.querySelectorAll(".set > .tiles")) {
    grid.style.removeProperty("grid-template-columns");
    const n = grid.children.length;
    if (n < 2) continue;
    const gap = Number.parseFloat(getComputedStyle(grid).columnGap) || 0;
    const min = Number.parseFloat(getComputedStyle(grid.closest(".sets") ?? grid).getPropertyValue("--tile")) || 124;
    const most = Math.max(1, Math.floor((grid.clientWidth + gap) / (min + gap)));
    const rows = Math.ceil(n / most);
    grid.style.gridTemplateColumns = `repeat(${Math.ceil(n / rows)}, minmax(0, 1fr))`;
  }
}

/** A list marked data-pack (the collection) lays a page's narrow items first, so they share rows instead of
 *  each starting a new one after a full-width item. Lists in a meaningful order (search results) don't. */
function packOrder(box, set) {
  if (!("pack" in box.dataset)) return;
  const items = [...box.children];
  const width = (el) => Number.parseFloat(el.style.getPropertyValue("--n")) || 1;
  [...set].sort((a, b) => width(items[a]) - width(items[b]) || a - b).forEach((i, rank) => (items[i].style.order = String(rank)));
}

function turn(box, page) {
  const { pages } = box;
  const key = box.dataset.paged;
  const p = Math.max(0, Math.min(pages.length - 1, page));
  pageAt.set(key, p);
  const items = [...box.children];
  const shown = new Set(pages[p]);
  items.forEach((el, i) => (el.hidden = !shown.has(i)));
  packOrder(box, shown);
  const ctrl = document.querySelector(`[data-pager="${key}"]`);
  if (!ctrl) return;
  ctrl.hidden = pages.length < 2;
  $(".of", ctrl).textContent = `${p + 1} / ${pages.length}`;
  $("[data-turn='-1']", ctrl).disabled = p === 0;
  // The next button names what the next page starts with: people page to find a friend or a line.
  const ahead = $("[data-turn='1']", ctrl);
  const peek = pages[p + 1] ? (items[pages[p + 1][0]]?.dataset.peek ?? "") : "";
  ahead.disabled = p === pages.length - 1;
  for (const name of $(".peek", ahead).children) name.classList.toggle("on", name.dataset.p === String(p));
  ahead.setAttribute("aria-label", peek ? `${T.pageNext}: ${peek}` : T.pageNext);
  if (key === "collection") drawWires();
}

/** One screen: the agent portraits take the roster's space, as large as all of them fit (54–220px). */
function fitRoster() {
  const list = $(".ag-list");
  if (!list || !list.offsetParent) return;
  list.style.removeProperty("--pick");
  list.style.removeProperty("grid-template-columns");
  if (!FIT.matches) return;
  const n = list.children.length, W = list.clientWidth, H = list.clientHeight, gap = 6;
  // Best fit: for each column count, the largest square both the width and the height allow; keep the
  // biggest (54-220px). What width or height is left over is split on both sides by centring.
  let size = 54, cols = Math.max(1, Math.floor((W + gap) / (54 + gap)));
  for (let c = 1; c <= n; c++) {
    const rows = Math.ceil(n / c);
    const s = Math.floor(Math.min((W - (c - 1) * gap) / c, (H - (rows - 1) * gap) / rows, 220));
    if (s > size) { size = s; cols = c; }
  }
  // Exactly that many columns of exactly that size: a stretching grid would make the squares taller than
  // the size the fit was worked out for, and they would overflow onto a second page.
  list.style.setProperty("--pick", `${size}px`);
  list.style.gridTemplateColumns = `repeat(${cols}, ${size}px)`;
}

// The collection's wiring: every skin line is cabled to a bus along the bottom. A complete line is powered
// (its cable glows, a current runs to the bus); an incomplete one is a dead wire. The cables run behind the
// panels and show in the gaps between them, so the gaps carry something: how much of each set you own.
// One screen only (on a phone the lines stack and there are no gaps); still in light mode and reduced motion.
function drawWires() {
  const view = $("#view.collection-view");
  const svg = view && $(".wires", view);
  const sets = view && $(".sets", view);
  const terminal = view && $(".terminal", view);
  if (!svg || !sets) return;
  svg.innerHTML = "";
  if (terminal) terminal.hidden = true;
  if (!FIT.matches) return;
  const vb = view.getBoundingClientRect(), sb = sets.getBoundingClientRect();
  const panels = [...sets.children].filter((p) => !p.hidden).map((p) => ({ r: p.getBoundingClientRect(), done: p.dataset.done === "1" }));
  if (!panels.length) return;
  const X = (x) => x - vb.left, Y = (y) => y - vb.top;
  const lowest = Math.max(...panels.map((p) => p.r.bottom));
  const busY = Math.round(Y(Math.min(lowest + (sb.bottom - lowest) / 2, sb.bottom - 4)));
  const endX = Math.round(X(sb.right) - 64);
  svg.setAttribute("viewBox", `0 0 ${Math.round(vb.width)} ${Math.round(vb.height)}`);
  const out = [];
  let firstLive = Infinity, firstX = Infinity;
  for (const p of panels) {
    const sx = Math.round(X(p.r.right)), sy = Math.round(Y(p.r.top) + 36);
    // The gap to its right: the gutter before the next panel in its row, else the free space at the row's end.
    const next = panels.filter((q) => q !== p && Math.abs(q.r.top - p.r.top) < 4 && q.r.left >= p.r.right - 1).sort((a, b) => a.r.left - b.r.left)[0];
    const room = next ? next.r.left - p.r.right : sb.right - p.r.right;
    const gx = Math.round(next ? X(p.r.right + room / 2) : X(p.r.right) + Math.max(3, Math.min(28, room / 2)));
    const d = `M${sx} ${sy}H${gx}V${busY}`;
    firstX = Math.min(firstX, gx);
    if (p.done) firstLive = Math.min(firstLive, gx);
    out.push(`<path class="wire${p.done ? " on" : ""}" d="${d}"/>${p.done ? `<path class="current" d="${d}"/>` : ""}<rect class="joint${p.done ? " on" : ""}" x="${gx - 3}" y="${busY - 3}" width="6" height="6"/>`);
  }
  const bus = `<path class="bus" d="M${firstX} ${busY}H${endX}"/>${Number.isFinite(firstLive) ? `<path class="bus on" d="M${firstLive} ${busY}H${endX}"/><path class="current" d="M${firstLive} ${busY}H${endX}"/>` : ""}`;
  svg.innerHTML = bus + out.join("");
  if (terminal) {
    terminal.hidden = false;
    terminal.style.left = `${endX}px`;
    terminal.style.top = `${busY}px`;
    terminal.classList.toggle("on", Number.isFinite(firstLive));
  }
}

function repage() {
  for (const box of document.querySelectorAll("[data-paged]")) paginate(box);
}

/** The paged list in view: the finder's results while it is open, else the open section's. */
const pagedInView = () => {
  const open = $("#finder")?.hidden === false ? $("#finder [data-paged]") : null;
  return [open, ...document.querySelectorAll("[data-paged]")].find((b) => b?.offsetParent && b.pages?.length > 1);
};
document.addEventListener("click", (e) => {
  const btn = e.target.closest("[data-turn]");
  if (!btn) return;
  const box = $(`[data-paged="${btn.closest("[data-pager]").dataset.pager}"]`);
  if (box) turn(box, (pageAt.get(box.dataset.paged) ?? 0) + Number(btn.dataset.turn));
});
// The wheel and PageUp/PageDown turn pages where nothing scrolls.
let wheelAcc = 0, wheelAt = 0;
addEventListener("wheel", (e) => {
  if (!FIT.matches || document.querySelector(".stage")) return;
  const box = e.target.closest?.(".view, .results")?.querySelector("[data-paged]");
  if (!box || !(box.pages?.length > 1)) return;
  wheelAcc += e.deltaY;
  if (Math.abs(wheelAcc) < 60 || performance.now() - wheelAt < 450) return;
  turn(box, (pageAt.get(box.dataset.paged) ?? 0) + Math.sign(wheelAcc));
  wheelAcc = 0;
  wheelAt = performance.now();
}, { passive: true });
addEventListener("keydown", (e) => {
  if ((e.key !== "PageDown" && e.key !== "PageUp") || document.querySelector(".stage")) return;
  const box = pagedInView();
  if (!box) return;
  e.preventDefault();
  turn(box, (pageAt.get(box.dataset.paged) ?? 0) + (e.key === "PageDown" ? 1 : -1));
});

/** When any tab's label doesn't fit, every tab shows only its icon (the label stays as its name and tooltip). */
function fitTabs() {
  const tabs = $(".tabs");
  if (!tabs) return;
  tabs.classList.remove("icons");
  const cut = [...tabs.querySelectorAll("button .roll")].some((r) => r.firstElementChild.scrollWidth > r.clientWidth + 0.5);
  tabs.classList.toggle("icons", cut);
}

function render() {
  renderBoard();
  renderToday();
  renderResults();
  renderSuggest();
  renderSection();
}

// ---------- sections ----------

/** The section whose panels slide in when its content lands (once, after a tab change). */
let opening = null;
/** False until the first section is shown: the page's first paint isn't a tab change. */
let booted = false;
const still = () => reduced() || document.documentElement.classList.contains("lite");
const EASE_OPEN = "cubic-bezier(.16, 1, .3, 1)";

/** A tab's pane opens from the console's side to the right: a soft wipe with a short slide. */
function openPane(el) {
  if (!el) return;
  for (const a of el.getAnimations()) if (a.id === "open") a.cancel();
  const frames = still()
    ? [{ opacity: 0 }, { opacity: 1 }]
    : [
        { clipPath: "inset(0 100% 0 0 round 22px)", transform: "translateX(-28px)", opacity: 0.35 },
        { clipPath: "inset(0 0% 0 0 round 0px)", transform: "translateX(0)", opacity: 1 },
      ];
  el.animate(frames, { id: "open", duration: still() ? 180 : 560, easing: still() ? "linear" : EASE_OPEN });
}

/** The pane's panels follow the wipe, one after another. */
function openPanels(el) {
  if (!el || still()) return;
  [...el.children].slice(0, 10).forEach((c, i) =>
    c.animate([{ opacity: 0, transform: "translateX(-22px)" }, { opacity: 1, transform: "translateX(0)" }], { duration: 460, delay: 90 + i * 60, easing: EASE_OPEN, fill: "backwards" }),
  );
}

function go(name) {
  const before = section;
  section = SECTIONS.includes(name) ? name : "wishlist";
  if (location.hash !== `#/${section}`) history.replaceState(null, "", `#/${section}`);
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-current", String(b.dataset.section === section));
  $("#board").hidden = section !== "wishlist";
  $("#view").hidden = section === "wishlist";
  if (section === "wishlist") fitBoard();
  const changed = before !== section && booted;
  booted = true;
  opening = changed ? section : null;
  renderSection();
  repage();
  if (changed) openPane(section === "wishlist" ? $("#board") : $("#view"));
}

async function load(key, path) {
  if (!cache[key]) cache[key] = api(path).then((r) => r.body).catch((err) => { delete cache[key]; throw err; });
  return cache[key];
}

function renderSection() {
  const view = $("#view");
  if (!view || section === "wishlist") return;
  // The stats chart keeps its turned view across redraws (a filter chip redraws the section).
  const turned = view.querySelector(".sc-views [aria-pressed='true']")?.dataset.view;
  statsChart?.destroy();
  statsChart = null;
  view.className = `view ${section}-view`;
  const landed = () => {
    if (opening !== section) return;
    opening = null;
    openPanels(view);
  };
  if (section === "collection") {
    view.innerHTML = collectionHtml();
    repage();
    return landed();
  }
  const draw = { shops: [shopsHtml, "shops", "/api/shops"], stats: [statsHtml, "stats", "/api/stats"], agents: [agentsHtml, "agents", "/api/agents"], settings: [settingsHtml, "settings", "/api/settings"] }[section];
  if (!draw) return;
  const [html, key, path] = draw;
  if (!cache[key]) view.innerHTML = `<div class="view-note panel">${esc(T.actLoading)}</div>`;
  Promise.all([load(key, path), key === "settings" ? load("help", "/api/help").then((h) => (helpData = h)).catch(() => null) : null])
    .then(([data]) => {
      if (section !== key) return;
      view.innerHTML = html(data);
      if (key === "agents") fitRoster();
      const host = key === "stats" && view.querySelector("#statsChart");
      if (host)
        statsChart = mountStatsChart(host, data, statsPlayers, {
          filter: statsWho,
          view: turned ?? "now",
          onPick: (p) => {
            statsWho = p;
            renderSection();
          },
          t: { now: T.chartNow, run: T.chartRun, viewNow: T.chartViewNow, viewRun: T.chartViewRun, win: T.chartWin, loss: T.chartLoss, draw: T.chartDraw, rail: T.chartRail, label: T.chartLabel, keys: T.chartKeys, acs: T.statsAcs, kd: T.statsKd, hs: T.statsHs },
        });
      repage();
      landed();
    })
    .catch((err) => { if (err.fatal) center(err.message); else view.innerHTML = `<div class="view-note panel">${esc(fill(T.actFailed, { why: err.message }))}</div>`; });
}

function collectionHtml() {
  cascade = 0;
  if (!state.owned) return `<div class="view-note panel">${esc(T.colNone)}</div>`;
  const owned = ownedSet();
  const exact = exactSet();
  const pats = patterns();
  const lines = new Map();
  for (const s of skins) {
    if (!s.l) continue;
    const g = lines.get(s.l) ?? { line: s.l, all: [], have: 0 };
    g.all.push(s);
    if (owned.has(fold(s.n))) g.have++;
    lines.set(s.l, g);
  }
  const started = [...lines.values()].filter((g) => g.have > 0).sort((a, b) => b.have / b.all.length - a.have / a.all.length || b.have - a.have);
  return `<div class="view-head"><h2>${esc(T.colTitle)}</h2><span class="end"><span class="overline">${esc(fill(T.colOwned, { n: owned.size }))}</span>${pagerHtml("collection")}</span></div>
    <div class="sets" data-paged="collection" data-pack>${started
      .map((g) => {
        const pct = Math.round((g.have / g.all.length) * 100);
        const sorted = [...g.all].sort((a, b) => Number(owned.has(fold(b.n))) - Number(owned.has(fold(a.n))) || a.n.localeCompare(b.n));
        return `<section class="set panel" data-peek="${esc(g.line)}" data-done="${g.have === g.all.length ? 1 : 0}" style="--pct:${pct / 100};--n:${g.all.length}">
          <div class="set-head"><span class="name">${esc(g.line)}</span><span class="frac"><b>${g.have}</b>/${g.all.length}</span></div>
          <div class="progress"><i></i></div>
          <div class="tiles">${sorted.map((s) => tile(s, markOf(s, exact, pats), false, owned.has(fold(s.n)) ? "" : "missing")).join("")}</div>
        </section>`;
      })
      .join("")}</div>
    <svg class="wires" aria-hidden="true"></svg><div class="terminal" aria-hidden="true" hidden><b>${started.filter((g) => g.have === g.all.length).length}</b>/${started.length}</div>`;
}

function shopsHtml(list) {
  cascade = 0;
  const night = state.night;
  const left = (iso) => { const ms = Date.parse(iso) - Date.now(); return `${Math.floor(ms / 86_400_000)}d ${Math.floor((ms % 86_400_000) / 3_600_000)}h`; };
  const nightHtml = night
    ? `<section class="night panel" data-peek="${esc(T.nightTitle)}"><div class="set-head"><span class="name">${esc(T.nightTitle)}</span><span class="overline">${esc(fill(T.nightLeft, { time: left(night.expiresAt) }))}</span></div>
        <div class="tiles">${night.offers.map((o) => { const s = byName.get(fold(o.name)); return s ? tile(s, markOf(s, exactSet(), patterns()), false, "deal", o.discountedVp).replace("</button>", `<span class="off">-${o.percent ?? "?"}%</span></button>`) : ""; }).join("")}</div></section>`
    : "";
  const people = [...list].sort((a, b) => Number(b.self) - Number(a.self) || (a.name ?? "").localeCompare(b.name ?? ""));
  return `<div class="view-head"><h2>${esc(T.shopsTitle)}</h2>${pagerHtml("shops")}</div>
    ${people.length || nightHtml ? `<div class="shoplist" data-paged="shops">${nightHtml}${people
      .map((p) => `<section class="person panel" data-peek="${esc(p.self ? T.shopsYou : (p.name ?? "?"))}"><div class="set-head"><span class="name">${esc(p.self ? T.shopsYou : (p.name ?? "?"))}</span></div>
        <div class="tiles four">${p.offers.map((o) => { const s = byName.get(fold(o.name)); return s ? tile(s, markOf(s, exactSet(), patterns()), markOf(s, exactSet(), patterns()) === "mine" && p.self, "", o.vp) : ""; }).join("")}</div></section>`)
      .join("")}</div>` : ""}${people.length ? "" : `<div class="view-note panel">${esc(T.shopsNone)}</div>`}`;
}

let statsPlayers = [];
let statsChart = null;
const PLAYER_COLORS = ["#fab387", "#cba6f7", "#94e2d5", "#f5c2e7", "#89dceb", "#a6e3a1", "#f9e2af", "#eba0ac"];

function statsHtml(rows) {
  if (!rows.length) return `<div class="view-head"><h2>${esc(T.statsTitle)}</h2></div><div class="view-note panel">${esc(T.statsNone)}</div>`;
  const players = new Map();
  for (const r of [...rows].sort((a, b) => a.at.localeCompare(b.at))) {
    const p = players.get(r.puuid) ?? { puuid: r.puuid, name: r.riotName, rows: [] };
    p.name = r.riotName ?? p.name;
    p.rows.push(r);
    players.set(r.puuid, p);
  }
  const list = [...players.values()].sort((a, b) => b.rows.length - a.rows.length);
  list.forEach((p, i) => (p.color = PLAYER_COLORS[i % PLAYER_COLORS.length]));
  const shown = statsWho === "all" ? list : list.filter((p) => p.puuid === statsWho);
  const avg = (xs) => { const v = xs.filter((x) => typeof x === "number"); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
  const sum = (xs) => xs.reduce((a, b) => a + (b ?? 0), 0);
  const fmt = (x, d = 0) => (x === null || Number.isNaN(x) ? "–" : x.toFixed(d));
  const nm = (p) => esc((p.name ?? "?").split("#")[0]);
  const chips = `<div class="who"><i class="pill" aria-hidden="true"></i><button data-who="all" aria-current="${statsWho === "all"}">${roll(T.statsEveryone)}</button>${list.map((p) => `<button data-who="${esc(p.puuid)}" aria-current="${statsWho === p.puuid}"><i style="background:${p.color}"></i>${roll((p.name ?? "?").split("#")[0])}</button>`).join("")}</div>`;
  const table = `<table class="table"><thead><tr><th></th><th>${esc(T.statsMatches)}</th><th>${esc(T.statsWin)}</th><th>${esc(T.statsAcs)}</th><th>${esc(T.statsKd)}</th><th>${esc(T.statsHs)}</th></tr></thead><tbody>${shown
    .map((p) => { const r = p.rows; const wins = r.filter((x) => x.result === "win").length; const kd = sum(r.map((x) => x.kills)) / Math.max(1, sum(r.map((x) => x.deaths)));
      return `<tr><td><i style="background:${p.color}"></i>${nm(p)}</td><td>${r.length}</td><td>${fmt((wins / r.length) * 100)}%</td><td>${fmt(avg(r.map((x) => x.acs)))}</td><td>${fmt(kd, 2)}</td><td>${fmt(avg(r.map((x) => x.hs)))}%</td></tr>`; })
    .join("")}</tbody></table>`;
  // The chart (web/stats-chart.js) mounts into this figure once the view is in the page: the crew's form
  // as a box of matches you can turn (renderSection).
  statsPlayers = list.map(({ puuid, name, color }) => ({ puuid, name, color }));
  const chart = `<figure class="chart panel" id="statsChart"></figure>`;
  const rowsShown = shown.flatMap((p) => p.rows);
  const by = (key) => {
    const m = new Map();
    for (const r of [...rowsShown].sort((a, b) => a.at.localeCompare(b.at))) {
      const g = m.get(r[key]) ?? { k: r[key], n: 0, w: 0, acs: [], runs: [] };
      g.n++;
      if (r.result === "win") g.w++;
      g.acs.push(r.acs);
      g.runs.push(r.result);
      m.set(r[key], g);
    }
    return [...m.values()].sort((a, b) => b.n - a.n).slice(0, 6);
  };
  // Each agent or map as a run of its matches, oldest first: a square per match, filled for a win, outlined
  // for a loss, half for a draw (the countdown strip's module, the chart's beads). The run's length is how
  // much it's played, its fill the win rate, its end the recent form; then the games, the win rate (teal
  // at or above even) and the average ACS.
  const list2 = (title, groups) => `<section class="panel facts"><div class="fact-head"><span class="overline">${esc(title)}</span><span class="fact-cols" aria-hidden="true"><span>${esc(T.statsColN)}</span><span>${esc(T.statsColWin)}</span><span>${esc(T.statsColAcs)}</span></span></div>${groups
    .map((g) => {
      const rate = (g.w / g.n) * 100;
      const runs = g.runs.map((r) => `<i class="${r === "win" ? "w" : r === "draw" ? "d" : "l"}"></i>`).join("");
      return `<div class="fact"><span class="fact-k">${esc(g.k)}</span><span class="runs" aria-label="${g.w}/${g.n}">${runs}</span><span class="fact-n">${g.n}</span><b class="fact-w${rate >= 50 ? " up" : ""}">${fmt(rate)}%</b><span class="fact-a">${fmt(avg(g.acs))}</span></div>`;
    })
    .join("")}</section>`;
  return `<div class="view-head"><h2>${esc(T.statsTitle)}</h2></div>${chips}<div class="stats-grid">${chart}<section class="panel">${table}</section>${list2(T.statsAgents, by("agent"))}${list2(T.statsMaps, by("map"))}</div>`;
}

// ---------- agents: the #1 agent as a mastery-style card, its numbers, and every agent owned ----------

let agentPick = null;
let agentBoardData = null;
// ---------- the agent's coating: an original motif per agent, a tiling SVG used as a mask ----------
// Each agent gets one motif family and its own parameters (COATS), drawn from who the agent is; the
// UUID seeds the randomness, so a card draws the same every time. An agent Riot adds later falls back
// to its role's family (ROLE_COATS). The SVG is white on transparent: CSS gives it the colour.

const coatRng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const c1 = (n) => Math.round(n * 10) / 10;
const span = (r, [a, b]) => a + r() * (b - a);
const alpha = (r, lo = 0.35) => c1(lo + r() * (1 - lo));
const rad = (deg) => (deg * Math.PI) / 180;
const pt = (x, y) => `${c1(x)},${c1(y)}`;
const sq = (x, y, s, o) => `<rect x='${c1(x - s / 2)}' y='${c1(y - s / 2)}' width='${c1(s)}' height='${c1(s)}' fill='#fff' stroke='none' fill-opacity='${o}'/>`;

/** A seamless tile: the drawing repeated at the eight neighbouring offsets, so shapes crossing an edge wrap. */
function coatTile(W, H, body, w = 1.1) {
  const uses = [-W, 0, W].flatMap((x) => [-H, 0, H].map((y) => `<use href='#m' x='${x}' y='${y}'/>`)).join("");
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='${W}' height='${H}'><defs><g id='m' fill='none' stroke='#fff' stroke-width='${w}' stroke-linecap='square' stroke-linejoin='miter'>${body}</g></defs>${uses}</svg>`;
  return { url: `url('data:image/svg+xml,${encodeURIComponent(svg).replace(/'/g, "%27")}')`, W, H };
}

const MOTIFS = {
  /** Straight strokes: wind dashes, bolts (zig), cracks (jag), tripwires (nodes), struck marks (cross). */
  lines(r, { S = 200, n = 30, len = [12, 40], angle = 0, jitter = 6, kinks = 0, amp = 0, zig = false, nodes = 0, cross = false, w }) {
    let out = "";
    for (let i = 0; i < n; i++) {
      const x = r() * S, y = r() * S, L = span(r, len), a = rad(angle + (r() - 0.5) * 2 * jitter), o = alpha(r);
      const ux = Math.cos(a), uy = Math.sin(a);
      if (cross) {
        const h = L / 2, b = a + Math.PI / 2;
        out += `<path d='M${pt(x - ux * h, y - uy * h)}L${pt(x + ux * h, y + uy * h)}M${pt(x - Math.cos(b) * h, y - Math.sin(b) * h)}L${pt(x + Math.cos(b) * h, y + Math.sin(b) * h)}' stroke-opacity='${o}'/>`;
        continue;
      }
      const pts = [];
      for (let k = 0; k <= kinks + 1; k++) {
        const t = k / (kinks + 1), edge = k === 0 || k === kinks + 1;
        const side = edge ? 0 : zig ? (k % 2 ? 1 : -1) * amp * (0.6 + r() * 0.4) : (r() - 0.5) * 2 * amp;
        pts.push(pt(x + ux * L * t - uy * side, y + uy * L * t + ux * side));
      }
      out += `<polyline points='${pts.join(" ")}' stroke-opacity='${o}'/>`;
      if (r() < nodes) out += sq(x, y, 3, o) + sq(x + ux * L, y + uy * L, 3, o);
    }
    return coatTile(S, S, out, w);
  },
  /** Rings: sonar arcs, full ripples, tilted orbits (squash), reticles (ticks), scallops on a grid. */
  rings(r, { S = 220, n = 5, radius = [14, 30], count = 3, step = 6, arc = 1, squash = 1, ticks = false, grid = 0, from = null, w }) {
    let out = "";
    const centres = grid
      ? Array.from({ length: (S / grid) ** 2 }, (_, i) => [((i % (S / grid)) + (Math.floor(i / (S / grid)) % 2) * 0.5) * grid, Math.floor(i / (S / grid)) * grid])
      : Array.from({ length: n }, () => [r() * S, r() * S]);
    for (const [x, y] of centres) {
      const R0 = span(r, radius), tilt = r() * 180, a0 = from ?? r() * Math.PI * 2;
      for (let j = 0; j < count; j++) {
        const R = R0 + j * step, o = grid ? c1(1 - j * 0.22) : alpha(r);
        if (arc >= 1) out += `<ellipse cx='${c1(x)}' cy='${c1(y)}' rx='${c1(R)}' ry='${c1(R * squash)}' transform='rotate(${c1(tilt)} ${c1(x)} ${c1(y)})' stroke-opacity='${o}'/>`;
        else {
          const a1 = a0 + arc * Math.PI * 2;
          out += `<path d='M${pt(x + R * Math.cos(a0), y + R * Math.sin(a0))}A${c1(R)},${c1(R)} 0 ${arc > 0.5 ? 1 : 0} 1 ${pt(x + R * Math.cos(a1), y + R * Math.sin(a1))}' stroke-opacity='${o}'/>`;
        }
      }
      if (ticks) {
        const R = R0 + (count - 1) * step;
        out += [0, 90, 180, 270].map((d) => { const u = rad(d); return `<path d='M${pt(x + Math.cos(u) * (R - 4), y + Math.sin(u) * (R - 4))}L${pt(x + Math.cos(u) * (R + 7), y + Math.sin(u) * (R + 7))}'/>`; }).join("") + sq(x, y, 2.5, 1);
      }
    }
    return coatTile(S, S, out, w);
  },
  /** Hexagonal cells, some missing, a few filled. */
  cells(r, { size = 10, cols = 12, rows = 8, gap = 1.6, drop = 0.3, fill = 0.1, w }) {
    const hw = Math.sqrt(3) * size, W = c1(hw * cols), H = c1(size * 1.5 * rows);
    let out = "";
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        if (r() < drop) continue;
        const cx = i * hw + (j % 2) * (hw / 2), cy = j * size * 1.5, p = size - gap;
        const d = Array.from({ length: 6 }, (_, k) => pt(cx + p * Math.cos(rad(60 * k - 90)), cy + p * Math.sin(rad(60 * k - 90)))).join("L");
        const filled = r() < fill;
        out += `<path d='M${d}Z' stroke-opacity='${alpha(r)}'${filled ? ` fill='#fff' fill-opacity='.35'` : ""}/>`;
      }
    return coatTile(W, H, out, w);
  },
  /** A lattice of segments: a square map grid, a diamond mesh, or triangular facets. */
  lattice(r, { kind = "grid", step = 20, N = 10, keep = 0.8, knots = 0, fills = 0, w }) {
    const tri = kind === "tri", h = tri ? (step * Math.sqrt(3)) / 2 : step;
    const W = N * step, rows = tri ? 2 * Math.round((N * step) / (2 * h)) : N, H = c1(rows * h);
    let out = "";
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < N; i++) {
        if (kind === "diamond" && (i + j) % 2) continue;
        const x = i * step + (tri && j % 2 ? step / 2 : 0), y = j * h;
        const ends = kind === "grid" ? [[x + step, y], [x, y + step]] : kind === "diamond" ? [[x + step, y + step], [x - step, y + step]] : [[x + step, y], [x + step / 2, y + h], [x - step / 2, y + h]];
        for (const [ex, ey] of ends) if (r() < keep) out += `<path d='M${pt(x, y)}L${pt(ex, ey)}' stroke-opacity='${alpha(r, 0.25)}'/>`;
        if (tri && r() < fills) out += `<path d='M${pt(x, y)}L${pt(x + step, y)}L${pt(x + step / 2, y + h)}Z' fill='#fff' fill-opacity='${c1(0.12 + r() * 0.3)}' stroke='none'/>`;
        if (r() < knots) out += kind === "grid" ? `<path d='M${pt(x - 4, y)}L${pt(x + 4, y)}M${pt(x, y - 4)}L${pt(x, y + 4)}' stroke-width='1.6'/>` : sq(x, y, 3.5, 1);
      }
    return coatTile(W, H, out, w);
  },
  /** Strands that wander and taper: tendrils, flames (short, upward), vines with leaves or thorns. */
  curves(r, { S = 240, n = 8, len = 140, stepLen = 4, dir = 0, spread = 180, curl = 26, leaves = 0, thorns = 0, w = 1.1 }) {
    let out = "";
    for (let i = 0; i < n; i++) {
      let x = r() * S, y = r() * S, a = rad(dir + (r() - 0.5) * spread);
      const steps = Math.round(span(r, [len * 0.6, len]) / stepLen), pts = [[x, y]], o = alpha(r, 0.5);
      for (let k = 0; k < steps; k++) {
        a += rad((r() - 0.5) * curl);
        x += Math.cos(a) * stepLen;
        y += Math.sin(a) * stepLen;
        pts.push([x, y]);
        const nx = -Math.sin(a), ny = Math.cos(a), side = k % 2 ? 1 : -1;
        if (leaves && k % 5 === 2 && r() < leaves) {
          const tx = x + nx * side * 7 + Math.cos(a) * 4, ty = y + ny * side * 7 + Math.sin(a) * 4;
          out += `<path d='M${pt(x, y)}Q${pt(x + nx * side * 7, y + ny * side * 7)} ${pt(tx, ty)}Q${pt(x + Math.cos(a) * 6, y + Math.sin(a) * 6)} ${pt(x, y)}Z' fill='#fff' fill-opacity='${c1(o * 0.6)}' stroke='none'/>`;
        }
        if (thorns && k % 3 === 1 && r() < thorns) out += `<path d='M${pt(x - Math.cos(a) * 2, y - Math.sin(a) * 2)}L${pt(x + nx * side * 6 + Math.cos(a) * 2, y + ny * side * 6 + Math.sin(a) * 2)}L${pt(x + Math.cos(a) * 2, y + Math.sin(a) * 2)}' fill='#fff' fill-opacity='${o}' stroke='none'/>`;
      }
      // Tapered: thick at the root, hair-thin at the tip.
      const third = Math.ceil(pts.length / 3);
      [1.8, 1, 0.45].forEach((k, part) => {
        const seg = pts.slice(part * third, (part + 1) * third + 1);
        if (seg.length > 1) out += `<polyline points='${seg.map(([px, py]) => pt(px, py)).join(" ")}' stroke-width='${c1(w * k)}' stroke-opacity='${o}' stroke-linecap='round' stroke-linejoin='round'/>`;
      });
    }
    return coatTile(S, S, out, w);
  },
  /** Horizontal waves: a smooth swell, or a sharp waveform whose loudness varies along the line. */
  waves(r, { W = 240, H = 200, rows = 8, amp = 6, k = 2, sharp = false, loud = 0, w }) {
    let out = "";
    for (let j = 0; j < rows; j++) {
      const y0 = (j + 0.5) * (H / rows), ph = r() * Math.PI * 2, kk = sharp ? k * (2 + (j % 3)) : k, m = 1 + Math.floor(r() * 3), pts = [];
      for (let x = 0; x <= W; x += sharp ? W / (kk * 4) : 3) {
        const t = (x / W) * Math.PI * 2;
        const env = loud ? 1 - loud + loud * Math.abs(Math.sin(t * m * 0.5 + ph)) : 1;
        const wave = sharp ? [0, 1, 0, -1][Math.round((x / W) * kk * 4) % 4] : Math.sin(t * kk + ph);
        pts.push(pt(x, y0 + wave * amp * env));
      }
      out += `<polyline points='${pts.join(" ")}' stroke-opacity='${alpha(r, 0.45)}'/>`;
    }
    return coatTile(W, H, out, w);
  },
  /** Shards: thin crystal slivers or broad angular facets; doubled leaves a shifted echo, like a rift. */
  shards(r, { S = 220, n = 18, size = [16, 50], aspect = 0.3, angle = 0, jitter = 180, fill = 0.15, doubled = false, w }) {
    let out = "";
    for (let i = 0; i < n; i++) {
      const x = r() * S, y = r() * S, L = span(r, size), Wd = L * aspect * (0.6 + r() * 0.6), a = rad(angle + (r() - 0.5) * 2 * jitter), o = alpha(r);
      const ux = Math.cos(a), uy = Math.sin(a), nx = -uy, ny = ux, skew = (r() - 0.5) * 0.6;
      const p = [[x + ux * L * 0.5, y + uy * L * 0.5], [x - ux * L * 0.5 + nx * Wd * (0.5 + skew), y - uy * L * 0.5 + ny * Wd * (0.5 + skew)], [x - ux * L * 0.3 - nx * Wd * 0.5, y - uy * L * 0.3 - ny * Wd * 0.5]];
      const d = `M${p.map(([px, py]) => pt(px, py)).join("L")}Z`;
      out += `<path d='${d}' stroke-opacity='${o}' fill='#fff' fill-opacity='${c1(fill * o)}'/>`;
      if (doubled) out += `<path d='${d}' transform='translate(4 -3)' stroke-opacity='${c1(o * 0.45)}'/>`;
    }
    return coatTile(S, S, out, w);
  },
  /** Points: four-point glints with dust, bubbles, or small diamonds. */
  points(r, { S = 200, n = 30, shape = "star", size = [2, 7], dust = 0, w }) {
    let out = "";
    for (let i = 0; i < n; i++) {
      const x = r() * S, y = r() * S, s = span(r, size), o = alpha(r);
      if (shape === "star") out += `<path d='M${pt(x, y - s)}Q${pt(x, y)} ${pt(x + s, y)}Q${pt(x, y)} ${pt(x, y + s)}Q${pt(x, y)} ${pt(x - s, y)}Q${pt(x, y)} ${pt(x, y - s)}Z' fill='#fff' fill-opacity='${o}' stroke='none'/>`;
      else if (shape === "bubble") out += `<circle cx='${c1(x)}' cy='${c1(y)}' r='${c1(s)}' stroke-opacity='${o}'${r() < 0.25 ? ` fill='#fff' fill-opacity='.3'` : ""}/>`;
      else out += `<path d='M${pt(x, y - s)}L${pt(x + s * 0.6, y)}L${pt(x, y + s)}L${pt(x - s * 0.6, y)}Z' stroke-opacity='${o}'${r() < 0.4 ? ` fill='#fff' fill-opacity='${c1(o * 0.5)}'` : ""}/>`;
    }
    for (let i = 0; i < dust; i++) out += sq(r() * S, r() * S, 1.2, alpha(r, 0.2));
    return coatTile(S, S, out, w);
  },
  /** A blast: rays thrown out of a few centres, with fragments. */
  burst(r, { S = 240, n = 3, rays = [9, 14], inner = [6, 12], len = [16, 46], frags = 10, w }) {
    let out = "";
    for (let i = 0; i < n; i++) {
      const x = r() * S, y = r() * S, k = Math.round(span(r, rays)), r0 = span(r, inner);
      for (let j = 0; j < k; j++) {
        const a = ((j + r() * 0.6) / k) * Math.PI * 2, L = span(r, len), o = alpha(r);
        out += `<path d='M${pt(x + Math.cos(a) * r0, y + Math.sin(a) * r0)}L${pt(x + Math.cos(a) * (r0 + L), y + Math.sin(a) * (r0 + L))}' stroke-opacity='${o}'/>`;
      }
      for (let j = 0; j < frags; j++) {
        const a = r() * Math.PI * 2, d = r0 + span(r, len) * (0.8 + r() * 0.5);
        out += sq(x + Math.cos(a) * d, y + Math.sin(a) * d, 1.5 + r() * 3, alpha(r));
      }
    }
    return coatTile(S, S, out, w);
  },
  /** Circuit traces on a grid, turning by 45 degrees, ending in pads. */
  circuit(r, { N = 20, step = 10, n = 18, len = [4, 12], pads = "round", w }) {
    const S = N * step, dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
    let out = "";
    for (let i = 0; i < n; i++) {
      let x = Math.floor(r() * N) * step, y = Math.floor(r() * N) * step, d = Math.floor(r() * 4) * 2;
      const pts = [pt(x, y)], o = alpha(r, 0.5), steps = Math.round(span(r, len));
      for (let k = 0; k < steps; k++) {
        if (r() < 0.25) d = (d + (r() < 0.5 ? 1 : 7)) % 8;
        x += dirs[d][0] * step;
        y += dirs[d][1] * step;
        pts.push(pt(x, y));
      }
      out += `<polyline points='${pts.join(" ")}' stroke-opacity='${o}'/>`;
      out += pads === "round" ? `<circle cx='${c1(x)}' cy='${c1(y)}' r='2.6' stroke-opacity='${o}'/>` : sq(x, y, 4, o);
    }
    return coatTile(S, S, out, w);
  },
};

/** Every current agent, keyed by lowercase name: a family and the parameters that make it theirs. */
const COATS = {
  astra: ["points", { n: 26, shape: "star", size: [2, 8], dust: 40 }], // a star chart: glints and dust
  breach: ["lines", { n: 9, len: [60, 120], angle: 8, jitter: 25, kinks: 7, amp: 5 }], // fault lines through rock
  brimstone: ["lattice", { kind: "grid", step: 24, N: 9, keep: 0.55, knots: 0.12 }], // a strike map with target crosses
  chamber: ["rings", { S: 192, grid: 32, radius: [15, 15], count: 3, step: 4.5, arc: 0.5, from: Math.PI }], // deco scallops
  clove: ["points", { n: 24, shape: "diamond", size: [3, 7], dust: 18 }], // small diamonds drifting
  cypher: ["lines", { n: 10, len: [90, 170], angle: 0, jitter: 90, nodes: 1, w: 0.8 }], // tripwires pinned at both ends
  deadlock: ["lattice", { kind: "diamond", step: 14, N: 14, keep: 0.82, knots: 0.07, w: 0.8 }], // nanowire mesh, knotted
  fade: ["curves", { n: 7, len: 170, curl: 30, dir: -100, spread: 120, w: 1.3 }], // tendrils that taper to nothing
  gekko: ["points", { S: 210, n: 30, shape: "bubble", size: [2, 9] }], // globules
  harbor: ["waves", { rows: 9, amp: 5, k: 2 }], // a slow swell
  hush: ["rings", { n: 6, radius: [16, 34], count: 2, step: 7, squash: 0.32 }], // tilted orbits, things held in the air
  iso: ["cells", { size: 15, cols: 8, rows: 8, gap: 2.4, drop: 0.45, fill: 0.04 }], // a broken energy shield
  jett: ["lines", { n: 44, len: [10, 48], angle: -14, jitter: 4, w: 0.9 }], // wind, fine and fast
  "kay/o": ["circuit", { N: 24, step: 8, n: 26, len: [3, 9], pads: "square", w: 0.9 }], // dense machine traces, square pads
  killjoy: ["circuit", { N: 18, step: 12, n: 14, len: [6, 14], pads: "round" }], // looser traces, round solder pads
  miks: ["waves", { rows: 7, amp: 7, k: 3, sharp: true, loud: 0.8, w: 0.9 }], // a waveform, loud and quiet
  neon: ["lines", { n: 14, len: [40, 80], angle: -8, jitter: 8, kinks: 5, amp: 6, zig: true }], // electric bolts
  omen: ["shards", { n: 14, size: [24, 64], aspect: 0.4, jitter: 180, fill: 0.18 }], // broad shadow shards
  phoenix: ["curves", { n: 16, len: 46, stepLen: 3, curl: 40, dir: -90, spread: 40, w: 1.2 }], // short flames flicking up
  raze: ["burst", { n: 3, rays: [10, 15], len: [14, 44], frags: 12 }], // blasts and fragments
  reyna: ["shards", { n: 22, size: [14, 44], aspect: 0.18, angle: -90, jitter: 14, fill: 0.25 }], // upright crystals
  sage: ["lattice", { kind: "tri", step: 22, N: 10, keep: 0.6, fills: 0.12 }], // ice facets
  skye: ["curves", { n: 8, len: 150, curl: 22, dir: -70, spread: 90, leaves: 0.8, w: 1 }], // vines in leaf
  sova: ["rings", { n: 4, radius: [10, 22], count: 4, step: 8, arc: 0.28 }], // recon arcs
  tejo: ["rings", { n: 4, radius: [8, 12], count: 2, step: 7, ticks: true }], // target reticles
  veto: ["lines", { n: 22, len: [8, 14], cross: true, jitter: 10, angle: 45 }], // struck out: small crosses
  viper: ["cells", { size: 9, cols: 14, rows: 12, gap: 1.4, drop: 0.3, fill: 0.14 }], // small toxic cells
  vyse: ["curves", { n: 7, len: 160, curl: 18, dir: 20, spread: 160, thorns: 0.9, w: 1 }], // razor vines with thorns
  waylay: ["shards", { n: 30, size: [22, 72], aspect: 0.07, angle: -32, jitter: 3, fill: 0.4 }], // prism slivers of light
  yoru: ["shards", { n: 12, size: [20, 50], aspect: 0.3, angle: 24, jitter: 35, fill: 0.08, doubled: true }], // rifts with an echo
};
/** An agent Riot adds later gets its role's family; the UUID still makes it its own. */
const ROLE_COATS = {
  duelist: ["lines", { n: 34, len: [12, 44], angle: -20, jitter: 6 }],
  initiator: ["rings", { n: 4, radius: [10, 22], count: 3, step: 8, arc: 0.35 }],
  controller: ["curves", { n: 8, len: 150, curl: 20, dir: 0, spread: 360 }],
  sentinel: ["lattice", { kind: "diamond", step: 16, N: 12, keep: 0.7, knots: 0.05 }],
};

const coatCache = new Map();
/** The agent's coating: `{ url, W, H }`, a white-on-transparent tile to use as a mask. */
function agentCoat(a) {
  if (coatCache.has(a.id)) return coatCache.get(a.id);
  const [family, params] = COATS[a.name.toLowerCase()] ?? ROLE_COATS[(a.role ?? "").toLowerCase()] ?? ROLE_COATS.sentinel;
  const seed = parseInt(a.id.replace(/-/g, "").slice(0, 8), 16) || 1;
  const coat = MOTIFS[family](coatRng(seed), params);
  // Its drift: one tile per loop (so the loop is seamless), along the motif's own direction where it has
  // one (Jett's wind sideways, Phoenix's flames upward), else a slow diagonal; quick for the restless ones.
  const angle = params.angle ?? params.dir ?? (seed % 2 ? -45 : -135);
  const sx = Math.round(Math.cos((angle * Math.PI) / 180)), sy = Math.round(Math.sin((angle * Math.PI) / 180));
  const quick = { jett: 14, neon: 16, phoenix: 18, raze: 22, miks: 20, yoru: 26 }[a.name.toLowerCase()];
  coat.drift = { x: (sx || 1) * coat.W, y: sy * coat.H, t: quick ?? 48 };
  coatCache.set(a.id, coat);
  return coat;
}


/** sRGB hex ("rrggbb") to OKLCH [L, C, h°] (Björn Ottosson's OKLab). */
function oklch(hex) {
  const lin = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [0, 2, 4].map((i) => lin(Number.parseInt(hex.slice(i, i + 2), 16) / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}
/** OKLCH to sRGB hex, taking chroma down until the colour fits sRGB. */
function oklchHex(L, C, h) {
  const gam = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055);
  for (let c = C; ; c -= 0.005) {
    const A = c * Math.cos((h * Math.PI) / 180), B = c * Math.sin((h * Math.PI) / 180);
    const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3, m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3, s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
    const rgb = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
    if (c <= 0 || rgb.every((v) => v >= -0.001 && v <= 1.001)) return `#${rgb.map((v) => Math.round(Math.max(0, Math.min(1, gam(v))) * 255).toString(16).padStart(2, "0")).join("")}`;
  }
}
/** The coating's colours: the hues of the agent's dark backdrop gradient, rebuilt bright (OKLCH L .87,
 *  C up to .13), and spread ±35° around the strongest hue so it shifts like real foil. A near-grey backdrop
 *  has no hue to give, so it takes the accent's lavender. */
function holoColours(colors) {
  const lch = colors.map(oklch);
  const lead = lch.reduce((a, b) => (b[1] > a[1] ? b : a), lch[0]);
  const h = lead[1] < 0.02 ? 305 : lead[2];
  return [oklchHex(0.87, 0.13, h), oklchHex(0.9, 0.11, (h + 35) % 360), oklchHex(0.88, 0.12, (h + 325) % 360)];
}
const agentVars = (a) => {
  const [c1 = "313244", c2 = "11111b", c3 = c1] = a.colors ?? [];
  const [h1, h2, h3] = holoColours([c1, c2, c3]);
  return `--a1:#${c1};--a2:#${c2};--a3:#${c3};--h1:${h1};--h2:${h2};--h3:${h3};`;
};
const pct = (x) => `${Math.round(x * 100)}%`;
const num = (x, d = 0) => (typeof x === "number" && !Number.isNaN(x) ? x.toFixed(d) : "–");

// Riot's agent mastery (Patch 13.06), read with the shop: a level per Act and a lifetime level. Its portrait
// accents come at Act levels 4, 7 and 10 (and 10 stays the top through overlevel), so the display steps there.
const masteryTier = (lv) => (lv >= 10 ? 3 : lv >= 7 ? 2 : lv >= 4 ? 1 : 0);
/** The level an agent shows: this Act's, else its lifetime level; and which it is. */
const masteryShown = (m) => (m?.act != null ? { lv: m.act, act: true } : m?.life != null ? { lv: m.life, act: false } : null);
const masteryTitle = (a) => (a.mastery ? fill(T.agMasteryTitle, { act: a.mastery.act ?? "–", life: a.mastery.life ?? "–" }) : "");

function agentCard(a, top) {
  const s = a.stats;
  const coat = agentCoat(a);
  return `<button class="ag-card" data-flex="${esc(a.id)}" style="${agentVars(a)}--coat:${coat.url};--coat-size:${coat.W}px ${coat.H}px;--coat-dx:${coat.drift.x}px;--coat-dy:${coat.drift.y}px;--coat-t:${coat.drift.t}s" aria-label="${esc(`${T.agFlex}: ${a.name}`)}">
    <span class="ag-bgc"></span><span class="ag-word" style="background-image:url('${esc(a.background)}')"></span><span class="ag-holo"></span>
    <img class="ag-por" alt="" src="${esc(a.portrait)}">
    <span class="ag-top"><span class="ag-role">${a.roleIcon ? `<img alt="" src="${esc(a.roleIcon)}">` : ""}${esc(a.role ?? "")}</span>${top ? `<span>${esc(T.agTop)}</span>` : ""}</span>
    ${(() => {
      // The mastery plate: this Act's level big, the lifetime level under it; the match count when Riot's levels aren't known.
      const shown = masteryShown(a.mastery);
      if (shown) return `<span class="ag-mastery" data-tier="${shown.act ? masteryTier(shown.lv) : 0}" title="${esc(masteryTitle(a))}"><small>${esc(shown.act ? T.agAct : T.agLifetime)}</small><b>${shown.lv}</b>${shown.act && a.mastery.life != null ? `<span>${esc(T.agLifetime)} ${a.mastery.life}</span>` : ""}</span>`;
      return s ? `<span class="ag-mastery" data-tier="0"><small>${esc(T.agGames)}</small><b>${s.games}</b></span>` : "";
    })()}
    <span class="ag-foot"><span class="ag-name">${esc(a.name)}</span>
      ${s ? `<span class="ag-line">${esc(T.agWin)} ${pct(s.winRate)} · ${esc(T.agKd)} ${num(s.kd, 2)}</span><span class="ag-bar"><i style="--w:${s.winRate}"></i></span>` : `<span class="ag-line">${esc(fill(T.agNoGames, { agent: a.name }))}</span>`}
    </span>
    <span class="ag-sheen"></span><span class="ag-rim"></span>
  </button>`;
}

function agentStatsHtml(a) {
  const s = a.stats;
  if (!s) return `<div class="ag-stats panel"><div class="view-note">${esc(fill(T.agNoGames, { agent: a.name }))}</div></div>`;
  const tile = (v, label, hot = false) => `<div class="ag-s${hot ? " hot" : ""}"><b>${v}</b>${esc(label)}</div>`;
  return `<div class="ag-stats panel">
    <div class="ag-grid">
      ${tile(s.games, T.agGames)}${tile(pct(s.winRate), T.agWin, s.winRate >= 0.5)}${tile(num(s.kd, 2), T.agKd, s.kd >= 1)}
      ${tile(num(s.acs), T.agAcs)}${tile(`${num(s.hs)}%`, T.agHs)}${tile(num(s.adr), T.agAdr)}
      ${tile(s.kills, T.agKills)}${tile(s.assists, T.agAssists)}${tile(s.wins, T.agWins)}
    </div>
    ${s.bestMap ? `<div class="ag-row"><span class="overline">${esc(T.agBestMap)}</span><b>${esc(s.bestMap.name)}</b><span class="overline">${pct(s.bestMap.winRate)} · ${s.bestMap.games}</span></div>` : ""}
    <div class="ag-row"><span class="overline">${esc(fill(T.agForm, { n: s.form.length }))}</span><span class="ag-form">${s.form.map((r) => `<i class="${r}">${r.toUpperCase()}</i>`).join("")}</span></div>
  </div>`;
}

function agentsHtml(board) {
  agentBoardData = board;
  if (!board.agents.length) return `<div class="view-note panel">${esc(T.statsNone)}</div>`;
  const pick = board.agents.find((a) => a.id === agentPick) ?? board.agents.find((a) => a.id === board.top) ?? board.agents[0];
  agentPick = pick.id;
  // With Riot's levels on the board, a tile's corner number is always a level: no match counts beside them.
  const masteryKnown = board.agents.some((a) => a.mastery);
  const list = board.agents
    .map((a) => `<button class="ag-pick" data-agent="${esc(a.id)}" aria-current="${a.id === pick.id}" title="${esc([a.name, masteryTitle(a)].filter(Boolean).join(" · "))}" data-tier="${(() => { const sh = masteryShown(a.mastery); return sh?.act ? masteryTier(sh.lv) : 0; })()}" style="${agentVars(a)}">${a.icon ? `<img alt="" src="${esc(a.icon)}">` : esc(a.name.slice(0, 2))}${(() => { const sh = masteryShown(a.mastery); return sh ? `<small class="lv">${sh.lv}</small>` : a.stats && !masteryKnown ? `<small>${a.stats.games}</small>` : ""; })()}</button>`)
    .join("");
  return `<div class="view-head"><h2>${esc(T.agTitle)}</h2></div><div class="agents">
    ${agentCard(pick, pick.id === board.top)}
    <div class="ag-side">
      ${agentStatsHtml(pick)}
      <div class="ag-roster panel"><div class="set-head"><span class="overline">${esc(fill(T.agOwned, { n: board.agents.length }))}</span>${pagerHtml("agents")}</div>
        <div class="ag-list" data-paged="agents">${list}</div>
        ${board.ownedKnown ? "" : `<div class="ag-note">${esc(T.agOwnedGuess)}</div>`}
      </div>
    </div>
  </div>`;
}

/** Show off: the agent on a stage that turns under the pointer, its layers at different depths. */
function openFlex(id) {
  const a = agentBoardData?.agents.find((x) => x.id === id);
  if (!a || $(".flex")) return;
  const s = a.stats;
  const tile = (v, label) => `<div class="ag-s"><b>${v}</b>${esc(label)}</div>`;
  const el = document.createElement("div");
  el.className = "flex";
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", a.name);
  el.style.cssText = agentVars(a);
  el.innerHTML = `<div class="fx-room"></div><div class="fx-floor"></div>
    <div class="fx-rig"><div class="fx-word" style="background-image:url('${esc(a.background)}')"></div><div class="fx-ring"></div>
      <img class="fx-ghost" alt="" src="${esc(a.portrait)}"><img class="fx-por" alt="" src="${esc(a.portrait)}">
      ${Array.from({ length: 22 }, (_, i) => `<i class="fx-p" style="left:${(i * 37) % 90 + 5}%;--x:${((i * 53) % 80) - 40}px;--z:${((i * 71) % 300) - 150}px;animation-duration:${3 + (i % 5)}s;animation-delay:-${i % 6}s"></i>`).join("")}
      <div class="fx-name"><small>${esc([a.role, s ? `${s.games} ${T.agGames}` : null].filter(Boolean).join(" · "))}</small>${esc(a.name)}</div>
      ${s ? `<div class="fx-stats"><div class="ag-grid">${tile(pct(s.winRate), T.agWin)}${tile(num(s.kd, 2), T.agKd)}${tile(num(s.acs), T.agAcs)}${tile(`${num(s.hs)}%`, T.agHs)}${tile(num(s.adr), T.agAdr)}${tile(s.wins, T.agWins)}</div>
        ${s.bestMap ? `<div class="ag-row"><span class="overline">${esc(T.agBestMap)}</span><b>${esc(s.bestMap.name)}</b><span class="overline">${pct(s.bestMap.winRate)}</span></div>` : ""}
        <div class="ag-row"><span class="overline">${esc(fill(T.agForm, { n: s.form.length }))}</span><span class="ag-form">${s.form.map((r) => `<i class="${r}">${r.toUpperCase()}</i>`).join("")}</span></div></div>` : ""}
    </div>
    <div class="fx-hint">${esc(T.agDrag)}</div>
    <button class="x" aria-label="${esc(T.stageClose)}">${ICON.close("i")}</button>`;
  document.body.append(el);
  document.documentElement.classList.add("staged");
  const rig = $(".fx-rig", el);
  const calm = reduced();
  let ry = calm ? 0 : -16, rx = 3, drag = null, idle = 0, raf = 0;
  const set = () => rig.style.setProperty("transform", `rotateY(${ry}deg) rotateX(${rx}deg)`);
  set();
  el.addEventListener("pointerdown", (e) => {
    if (calm || e.target.closest(".x")) return;
    drag = { x: e.clientX, y: e.clientY, ry, rx };
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener("pointermove", (e) => {
    if (!drag) return;
    ry = Math.max(-40, Math.min(40, drag.ry + (e.clientX - drag.x) * 0.3));
    rx = Math.max(-10, Math.min(12, drag.rx - (e.clientY - drag.y) * 0.1));
    set();
  });
  el.addEventListener("pointerup", () => { drag = null; idle = performance.now(); });
  // At rest the stage sways slowly, as if on a turntable.
  const loop = (t) => {
    if (!drag) { ry += (Math.sin(t / 2400) * 22 - ry) * Math.min(1, 0.01 + (t - idle) / 50000); rx += (3 - rx) * 0.03; set(); }
    raf = requestAnimationFrame(loop);
  };
  if (!calm && !document.documentElement.classList.contains("lite")) raf = requestAnimationFrame(loop);
  const close = () => {
    cancelAnimationFrame(raf);
    removeEventListener("keydown", onKey);
    document.documentElement.classList.remove("staged");
    el.classList.add("out");
    setTimeout(() => el.remove(), calm ? 0 : 150);
  };
  const onKey = (e) => e.key === "Escape" && close();
  addEventListener("keydown", onKey);
  $(".x", el).addEventListener("click", close);
  $(".x", el).focus();
}

/** The agent card leans toward the pointer, its layers sliding at different depths. */
function tiltCard(e) {
  const card = e.target.closest?.(".ag-card");
  for (const c of document.querySelectorAll(".ag-card.live")) if (c !== card) c.classList.remove("live"), c.removeAttribute("style-tilt"), c.style.removeProperty("--rx"), c.style.removeProperty("--ry"), c.style.removeProperty("--px"), c.style.removeProperty("--py");
  if (!card || reduced() || document.documentElement.classList.contains("lite")) return;
  // Measured on the card's own size around its centre, not its tilted outline: the tilt must not
  // change the numbers it is worked out from, or the card chases itself.
  const box = card.getBoundingClientRect();
  const w = card.offsetWidth, h = card.offsetHeight;
  const r = { left: box.left + box.width / 2 - w / 2, top: box.top + box.height / 2 - h / 2 };
  const px = Math.max(-0.5, Math.min(0.5, (e.clientX - r.left) / w - 0.5));
  const py = Math.max(-0.5, Math.min(0.5, (e.clientY - r.top) / h - 0.5));
  card.classList.add("live");
  card.style.setProperty("--ry", `${px * 12}deg`);
  card.style.setProperty("--rx", `${-py * 10}deg`);
  card.style.setProperty("--px", String(px * 2));
  card.style.setProperty("--py", String(py * 2));
  card.style.setProperty("--mx", `${e.clientX - r.left}px`);
  card.style.setProperty("--my", `${e.clientY - r.top}px`);
}

function settingsHtml(s, help = helpData) {
  const seg = (name, value, options) => `<div class="seg" role="radiogroup"><i class="pill" aria-hidden="true"></i>${options.map(([v, label]) => `<button role="radio" data-set="${v}" aria-checked="${value === v}">${roll(label)}</button>`).join("")}</div>`;
  const recap = s.recap;
  return `<div class="view-head"><h2>${esc(T.setTitle)}</h2></div><div class="settings">
    <section class="panel row-set"><div><div class="label">${esc(T.setLinked)}</div>${s.dead ? `<div class="warn">${esc(T.setDead)}</div>` : ""}</div></section>
    ${s.recapsOn ? `<section class="panel row-set"><div><div class="label">${esc(T.setRecaps)}</div><div class="hint">${esc(!recap ? T.setNotOnRoster : recap.enabled ? T.setRecapsHint : T.setOffHint)}</div></div>
      ${recap ? seg("recap", recap.enabled ? "on" : "off", [["on", T.setOn], ["off", T.setOff]]) : `<div class="set-pair"><button class="btn" data-set="on">${roll(T.setJoin)}</button><button class="btn danger" data-set="off">${roll(T.setKeepOut)}</button></div>`}</section>
      ${recap ? `<section class="panel row-set"><div><div class="label">${esc(T.setTrigger)}</div></div>${seg("trigger", recap.trigger, [["presence", T.setPresence], ["poll", T.setPoll]])}</section>
      <section class="panel row-set"><div></div><button class="btn danger" data-set="leave">${roll(T.setLeave)}</button></section>` : ""}` : `<section class="panel row-set"><div class="hint">${esc(T.actRecapsOff)}</div></section>`}
  </div>${help ? helpHtml(help) : ""}`;
}

// How it works: the bot's own guide (src/help.ts helpPage), under the settings. Its sections flow in
// columns and turn pages when they don't fit, so the settings page has no hole under four short rows.
let helpData = null;
/** One line of the guide: escaped, then its **bold**, `code` and Discord times (<t:…:t>, the reader's own). */
function helpLine(text) {
  return esc(text)
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/&lt;t:(\d+):t&gt;/g, (_, t) => esc(new Date(Number(t) * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })));
}
function helpHtml(h) {
  return `<section class="help panel"><div class="set-head"><span class="name">${helpLine(h.title)}</span>${pagerHtml("help")}</div>
    <p class="help-intro">${helpLine(h.intro)}</p>
    <div class="help-list" data-paged="help">${h.sections.map((sec) => `<div class="help-sec" data-peek="${esc(sec.name.replace(/[`*]/g, ""))}"><h3>${helpLine(sec.name)}</h3>${sec.lines.map((l) => `<p>${helpLine(l)}</p>`).join("")}</div>`).join("")}</div>
  </section>`;
}

async function setting(action) {
  try {
    const { body } = await api("/api/settings", { method: "POST", body: JSON.stringify({ action }) });
    cache.settings = Promise.resolve(body);
    $("#view").innerHTML = settingsHtml(body);
    repage();
    toast(body.message);
  } catch (err) {
    if (err.fatal) center(err.message);
    else toast(fill(T.actFailed, { why: err.message }), true);
  }
}

// The daily shop resets at 00:00 UTC: a grand countdown. Hours, minutes and seconds in squared cells,
// each digit rolling in as it changes, and the day as 24 squares, the board's own module: one lit per
// hour left, the current one draining by the minute. In the last minute the seconds take the warm
// colour; at zero the reset ritual takes over.
let resetTimer = 0;
let spokenAt = "";
/** Two digits in a cell; a digit that changes rolls in from above (not with reduced motion or in light mode). */
function setNum(u, value) {
  const b = $(`.reset .num[data-u="${u}"]`);
  if (!b) return;
  if (b.children.length !== 2) b.innerHTML = '<span class="d"></span><span class="d"></span>';
  const text = two(value);
  const calm = reduced() || document.documentElement.classList.contains("lite");
  [...b.children].forEach((d, i) => {
    if (d.textContent === text[i]) return;
    const first = d.textContent === "";
    d.textContent = text[i];
    if (!first && !calm) d.animate([{ transform: "translateY(-42%)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 420, easing: "cubic-bezier(.16, 1, .3, 1)" });
  });
}
function tickReset() {
  clearTimeout(resetTimer);
  const now = Date.now();
  const next = Math.ceil(now / DAY) * DAY;
  const left = resetting ? 0 : next - now;
  const h = Math.floor(left / 3_600_000);
  const m = Math.floor((left % 3_600_000) / 60_000);
  const s = Math.floor((left % 60_000) / 1000);
  const el = $(".reset");
  if (!el) return;
  el.classList.toggle("final", !resetting && left <= 60_000);
  $(".reset .lbl").textContent = resetting ? T.actResetting : T.actReset;
  setNum("h", h);
  setNum("m", m);
  setNum("s", s);
  // The day: one lit square per whole hour left, then the hour in progress draining by the minute.
  const hourLeft = (left % 3_600_000) / 3_600_000;
  // The burning edge: where the lit time ends (whole hours plus the hour in progress).
  const day = $(".reset .day");
  day?.style.setProperty("--whole", String(h));
  day?.style.setProperty("--hours", (h + hourLeft).toFixed(4));
  day?.classList.toggle("spent", left <= 0);
  // (While Flick is being played the squares are its board, so they are left alone.)
  if (!flick)
    [...el.querySelectorAll(".day > i")].forEach((sq, i) => {
      sq.className = i < h ? "lit" : i === h && hourLeft > 0 ? "now" : "";
      if (i === h) sq.style.setProperty("--fill", hourLeft.toFixed(3));
    });
  // Screen readers get one sentence, renewed each minute, instead of digits that change every second.
  const spoken = `${h}:${m}`;
  if (spoken !== spokenAt) {
    // A shine runs down the lit hours once each minute: motion that marks a change, not a loop.
    const sweep = $(".reset .sweep");
    if (spokenAt && sweep && !reduced() && !document.documentElement.classList.contains("lite")) sweep.animate([{ transform: "translateX(-100%)" }, { transform: "translateX(260%)" }], { duration: 1600, easing: "cubic-bezier(.16, 1, .3, 1)" });
    spokenAt = spoken;
    $(".reset .sr").textContent = resetting ? T.actResetting : fill(T.actResetLeft, { h, m });
  }
  // On the next whole second; the reset itself starts the ritual.
  resetTimer = setTimeout(() => (left <= 1000 && !resetting ? void awaitNewShop() : tickReset()), resetting ? 30_000 : Math.max(50, Math.min(1000 - (now % 1000) + 5, left)));
}

// ---------- Flick: the countdown box's reaction game ----------
// The day's 24 squares go dark; after a random wait one lights in spark teal, and the player clicks it (or
// presses Space) as fast as they can. Five flicks make a round, scored by their average; the server keeps
// each player's best round of the day and the crew's best (src/flick.ts). Clicking before the square lights
// is "too early" and that flick starts over.
const FLICKS = 5;
let flick = null; // { n, times, target, litAt, timer }
const flickOut = (text) => {
  const out = $(".reset .flick-out");
  if (out) out.textContent = text;
};
const flickSummary = (v) => [v?.mine ? fill(T.flickBest, { ms: v.mine }) : "", v?.crew ? fill(T.flickCrew, { ms: v.crew.ms, name: v.crew.name }) : ""].filter(Boolean).join(" · ");
async function flickBoard() {
  const { ok, body } = await api("/api/flick").catch(() => ({ ok: false }));
  if (ok && !flick) flickOut(flickSummary(body));
}
function flickStop(text = "") {
  if (!flick) return;
  clearTimeout(flick.timer);
  flick = null;
  $(".reset")?.classList.remove("flicking");
  for (const sq of document.querySelectorAll(".reset .day > i.target")) sq.classList.remove("target");
  const go = $(".reset .flick-go");
  if (go) go.textContent = T.flickPlay;
  flickOut(text);
  tickReset();
}
function flickStart() {
  if (flick) return flickStop();
  if (resetting) return;
  flick = { n: 0, times: [], target: -1, litAt: 0, timer: 0 };
  $(".reset")?.classList.add("flicking");
  for (const sq of document.querySelectorAll(".reset .day > i")) sq.className = "";
  const go = $(".reset .flick-go");
  if (go) go.textContent = "×";
  // Off the button, so Space flicks instead of pressing it again.
  document.activeElement?.blur?.();
  flickNext();
}
function flickNext() {
  if (!flick) return;
  flick.litAt = 0;
  flickOut(`${fill(T.flickRound, { n: flick.n + 1, total: FLICKS })} · ${T.flickWait}`);
  flick.timer = setTimeout(() => {
    if (!flick) return;
    const squares = [...document.querySelectorAll(".reset .day > i")];
    let i;
    do i = Math.floor(Math.random() * squares.length);
    while (i === flick.target && squares.length > 1);
    flick.target = i;
    squares[i]?.classList.add("target");
    flick.litAt = performance.now();
  }, 900 + Math.random() * 2100);
}
function flickHit(i) {
  if (!flick) return;
  if (!flick.litAt) {
    clearTimeout(flick.timer);
    flickOut(T.flickEarly);
    flick.timer = setTimeout(flickNext, 900);
    return;
  }
  if (i !== undefined && i !== flick.target) return;
  const ms = Math.round(performance.now() - flick.litAt);
  document.querySelectorAll(".reset .day > i")[flick.target]?.classList.remove("target");
  flick.times.push(ms);
  flick.n++;
  flick.litAt = 0;
  flickOut(fill(T.flickResult, { ms }));
  if (flick.n < FLICKS) flick.timer = setTimeout(flickNext, 600);
  else void flickFinish();
}
async function flickFinish() {
  const avg = Math.round(flick.times.reduce((a, b) => a + b, 0) / flick.times.length);
  flickStop(fill(T.flickResult, { ms: avg }));
  const { ok, body } = await api("/api/flick", { method: "POST", body: JSON.stringify({ ms: avg }) }).catch(() => ({ ok: false }));
  if (ok && !flick) flickOut(`${fill(T.flickResult, { ms: avg })} · ${flickSummary(body)}`);
}
document.addEventListener("click", (e) => {
  if (e.target.closest?.(".reset .flick-go")) flickStart();
});
document.addEventListener("pointerdown", (e) => {
  const sq = flick && e.target.closest?.(".reset .day > i");
  if (sq) flickHit([...sq.parentElement.children].indexOf(sq));
});
document.addEventListener("keydown", (e) => {
  if (!flick || e.key !== " " || e.target.closest?.("input, textarea, button")) return;
  e.preventDefault();
  flickHit();
});

// ---------- the reset ritual ----------
// At 00:00 UTC the old offers dim and the page waits for the bot's new shop; when it arrives (or on the
// first visit after a reset), today's offers are dealt in one by one on a snappy spring, and a wishlist
// hit ignites: a pulse, then its colour washes the room from where it landed.
const SEEN = "daily-drip.seen-shop";
let resetting = false;
async function awaitNewShop() {
  flickStop();
  resetting = true;
  const old = state.expiresAt;
  $("#today")?.classList.add("dim");
  tickReset();
  const until = Date.now() + 15 * 60_000;
  while (Date.now() < until) {
    await new Promise((r) => setTimeout(r, 4000));
    try {
      const { body } = await api("/api/wishlist");
      if (body.expiresAt && body.expiresAt !== old) {
        state = body;
        resetting = false;
        $("#today")?.classList.remove("dim");
        render();
        return ritual();
      }
    } catch {}
  }
  resetting = false;
  $("#today")?.classList.remove("dim");
  tickReset();
}
function ritual() {
  if (!state.expiresAt || !state.today.length) return;
  localStorage.setItem(SEEN, state.expiresAt);
  const tiles = [...document.querySelectorAll("#today .tile")];
  const calm = reduced();
  tiles.forEach((t) => { t.style.animation = "none"; t.style.opacity = "0"; });
  $("#today")?.classList.remove("pre-deal");
  tiles.forEach((t, i) => {
    setTimeout(() => {
      t.style.opacity = "";
      if (calm) return void t.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 280, easing: "linear" });
      // Dealt from above: drop, tilt, settle (Apple's snappy spring: 0.5s, bounce 0.15).
      spring({ from: 0, to: 1, duration: 0.5, bounce: 0.15, onUpdate: (k) => {
        t.style.transform = `translateY(${(1 - k) * -46}px) rotate(${(1 - k) * (i % 2 ? 7 : -7)}deg) scale(${0.92 + 0.08 * k})`;
        t.style.opacity = String(Math.min(1, k * 1.6));
      }, onDone: () => { t.style.transform = ""; t.style.opacity = ""; } });
      if (t.classList.contains("hit")) setTimeout(() => ignite(t, true), calm ? 0 : 420);
    }, i * 130);
  });
  setTimeout(() => {
    for (const s of document.querySelectorAll(".slot.hit")) ignite(s, false);
  }, tiles.length * 130 + 500);
}
let ignited = false;
function ignite(el, wave) {
  el.classList.remove("ignite");
  void el.offsetWidth;
  el.classList.add("ignite");
  // One colour wave from the first hit that lands.
  const img = $("img", el);
  if (wave && !ignited && img) {
    ignited = true;
    const b = el.getBoundingClientRect();
    void light(img.src, 1, { x: b.left + b.width / 2, y: b.top + b.height / 2 });
  }
}

/** Pointer motion, delegated: the sheen follows the pointer, the warm core leans 3px toward it, and a pill glides under the hovered item of a group. */
let hovered = null;
let warmTimer = 0;
function pointerMotion() {
  let last = null;
  addEventListener("pointermove", (e) => {
    pointer = { x: e.clientX, y: e.clientY };
    if (document.documentElement.classList.contains("lite")) return;
    const el = e.target.closest?.(".tile, .slot");
    if (last && last !== el) last.style.removeProperty("--lx"), last.style.removeProperty("--ly");
    last = el;
    if (el) {
      const r = el.getBoundingClientRect();
      el.style.setProperty("--mx", `${e.clientX - r.left}px`);
      el.style.setProperty("--my", `${e.clientY - r.top}px`);
      if (el.classList.contains("hit")) {
        el.style.setProperty("--lx", `${((e.clientX - r.left) / r.width - 0.5) * 6}px`);
        el.style.setProperty("--ly", `${((e.clientY - r.top) / r.height - 0.5) * 6}px`);
      }
    }
    if (!stage && el !== hovered) {
      hovered = el;
      clearTimeout(lightTimer);
      const img = el && $("img", el);
      const box = el?.getBoundingClientRect();
      const from = box ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { ...pointer };
      lightTimer = setTimeout(() => void light(img?.src ?? null, 1, from), img ? 120 : 400);
      // Lingering on a card warms its stage: details, the video's first seconds, the aura.
      clearTimeout(warmTimer);
      const name = el?.querySelector("[data-open]")?.dataset.open ?? el?.dataset.open;
      if (name) warmTimer = setTimeout(() => prewarm(byName.get(fold(name))), 220);
    }
    const item = e.target.closest?.(".tabs button, .seg button, .who button");
    for (const group of document.querySelectorAll(".tabs, .seg, .who")) {
      const pill = group.querySelector(":scope > .pill");
      if (!pill) continue;
      if (item && group.contains(item)) {
        const g = group.getBoundingClientRect();
        const r = item.getBoundingClientRect();
        // Entering the group, or leaving the current item: the pill appears in place, fully under the
        // hovered item. Sliding out from under the current item's solid background always looked cut
        // off, so the pill only glides between other items, where it is seen whole.
        const isCurrent = (b) => b?.getAttribute("aria-current") === "true" || b?.getAttribute("aria-checked") === "true";
        const entering = pill.style.getPropertyValue("--po") !== "1" || isCurrent(pill.from) || !pill.from?.isConnected;
        pill.from = item;
        if (entering) pill.classList.add("place");
        pill.style.setProperty("--px", `${r.left - g.left}px`);
        pill.style.setProperty("--pw", String(r.width / 100));
        pill.style.top = `${r.top - g.top}px`;
        if (entering) void pill.offsetWidth, pill.classList.remove("place");
        pill.style.setProperty("--po", "1");
      } else pill.style.setProperty("--po", "0");
    }
  }, { passive: true });
}

// ---------- motion: Apple-style springs ----------
// Duration + bounce (WWDC23 "Animate with springs"): ω = 2π/duration, ζ = 1 − bounce. Integrated per
// frame, so an animation can be retargeted mid-flight and keep its velocity (WWDC18 "Designing Fluid
// Interfaces"). smooth = 0.5s/0, snappy = 0.5s/0.15.
const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Developer switch for measuring: localStorage "daily-drip.off" = "aura,wave,video" turns pieces off. */
const off = (piece) => (localStorage.getItem("daily-drip.off") ?? "").split(",").includes(piece);
function spring({ from, to, velocity = 0, duration = 0.5, bounce = 0, onUpdate, onDone }) {
  const w = (2 * Math.PI) / duration;
  const k = w * w;
  const c = 2 * (1 - bounce) * w;
  let x = from, v = velocity, last = performance.now(), raf = 0, done = false;
  const step = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    const n = Math.max(1, Math.ceil(dt / 0.004));
    for (let i = 0; i < n; i++) {
      v += (-k * (x - to) - c * v) * (dt / n);
      x += v * (dt / n);
    }
    if (Math.abs(x - to) < 0.0008 && Math.abs(v) < 0.02) {
      x = to; v = 0; done = true;
      onUpdate(x, v);
      return void onDone?.();
    }
    onUpdate(x, v);
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return { stop: () => cancelAnimationFrame(raf), get x() { return x; }, get v() { return v; }, get done() { return done; } };
}

// ---------- the art lights the room ----------
// The halo's lights take their colours from the skin in view: sampled from its own picture
// (valorant-api serves it with access-control-allow-origin: *), the most saturated hues first.
const lightCache = new Map();
async function lightsOf(url) {
  if (!url) return null;
  const known = skins.find((x) => x.i === url)?.p;
  if (known?.length) return known.map((h) => `rgb(${parseInt(h.slice(0, 2), 16)} ${parseInt(h.slice(2, 4), 16)} ${parseInt(h.slice(4, 6), 16)})`);
  if (lightCache.has(url)) return lightCache.get(url);
  const job = (async () => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    // Its own address: the page's plain <img> copy is cached without the CORS header, and reusing it fails.
    img.src = `${url}?light`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = c.height = 48;
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(img, 0, 0, 48, 48);
    const px = g.getImageData(0, 0, 48, 48).data;
    const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
    for (let i = 0; i < px.length; i += 4) {
      const [r, gg, b, a] = [px[i], px[i + 1], px[i + 2], px[i + 3]];
      if (a < 160) continue;
      const max = Math.max(r, gg, b), min = Math.min(r, gg, b);
      const sat = max ? (max - min) / max : 0;
      if (sat < 0.25 || max < 50) continue;
      let h = max === min ? 0 : max === r ? ((gg - b) / (max - min)) % 6 : max === gg ? (b - r) / (max - min) + 2 : (r - gg) / (max - min) + 4;
      h = (h * 60 + 360) % 360;
      const bin = bins[Math.floor(h / 30)];
      const w = sat * sat * (max / 255);
      bin.w += w; bin.r += r * w; bin.g += gg * w; bin.b += b * w;
    }
    const top = bins.filter((b) => b.w > 0.5).sort((a, b) => b.w - a.w).slice(0, 3).map((b) => `rgb(${Math.round(b.r / b.w)} ${Math.round(b.g / b.w)} ${Math.round(b.b / b.w)})`);
    // No real colour (a silver or white skin): a neutral silver light, never the previous skin's.
    return top.length ? top : ["rgb(200 206 222)", "rgb(166 173 200)", "rgb(127 132 156)"];
  })().catch(() => null);
  lightCache.set(url, job);
  return job;
}
let lightTimer = 0;
let pointer = { x: innerWidth / 2, y: innerHeight / 2 };
/** Light the room with a skin's colours (or clear it with no url): a wave of the new light spreads
 * from `origin` (the card, the gun, or the pointer) across the screen and replaces the old one. */
async function light(url, strength = 1, origin = pointer) {
  clearTimeout(lightTimer);
  const root = document.documentElement;
  if (!url) {
    art.wave({ colors: null, level: 0 }, origin);
    return void root.classList.remove("lit", "lit-strong");
  }
  const colors = await lightsOf(url);
  if (!colors) return;
  const to = colors.slice(0, 3).map((c) => c.replace(/^rgb\(|\)$/g, ""));
  while (to.length < 3) to.push(to[to.length - 1]);
  art.wave({ colors: to, level: strength > 1 ? 1 : 0.55 }, origin);
  root.style.setProperty("--l1", colors[0]);
  root.style.setProperty("--l2", colors[1] ?? colors[0]);
  root.style.setProperty("--l3", colors[2] ?? colors[1] ?? colors[0]);
  root.classList.add("lit");
  root.classList.toggle("lit-strong", strength > 1);
}

// ---------- the aura (web/aura-worker.js): computed once per skin off the main thread ----------
let auraWorker = null;
const auraReady = new Set();
const worker = () => (auraWorker ??= new Worker("/aura-worker.js"));
/** Prepare a skin's aura in the background (on hover), so it is ready when the stage opens. */
async function prepareAura(skin) {
  if (!skin?.i || auraReady.has(skin.n) || typeof OffscreenCanvas === "undefined") return;
  auraReady.add(skin.n);
  try {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = `${skin.i}?light`;
    await img.decode();
    const bitmap = await createImageBitmap(img);
    worker().postMessage({ type: "prepare", key: skin.n, bitmap, colors: skin.p?.length ? skin.p : ["fab387", "f5c2e7", "cba6f7"] }, [bitmap]);
  } catch {
    auraReady.delete(skin.n);
  }
}
/** Hand a canvas to the worker and lay it out around the picture once the worker says how. */
function showAura(canvas, skin, heroRect) {
  if (typeof OffscreenCanvas === "undefined" || !canvas.transferControlToOffscreen) return;
  void prepareAura(skin);
  const off = canvas.transferControlToOffscreen();
  const onShown = (e) => {
    if (e.data.type !== "shown" || e.data.key !== skin.n) return;
    worker().removeEventListener("message", onShown);
    // The field is laid out relative to the picture: scale it so its picture box sits on the hero.
    const { hero, W, H } = e.data;
    const k = heroRect.width / hero.w;
    const layer = canvas.parentElement;
    const stage = layer.getBoundingClientRect();
    Object.assign(canvas.style, {
      left: `${heroRect.left - stage.left + layer.scrollLeft - hero.x * k}px`,
      top: `${heroRect.top - stage.top + layer.scrollTop + (heroRect.height - hero.h * k) / 2 - hero.y * k}px`,
      width: `${W * k}px`,
      height: `${H * k}px`,
    });
    canvas.classList.add("on");
  };
  worker().addEventListener("message", onShown);
  worker().postMessage({ type: "show", key: skin.n, canvas: off, still: reduced() || document.documentElement.classList.contains("lite") }, [off]);
}

// ---------- skin details and preview videos, warmed on hover ----------
const details = new Map();
const detailsOf = (name) => {
  if (!details.has(name)) details.set(name, api(`/api/skin?name=${encodeURIComponent(name)}`).then((r) => r.body).catch((err) => { details.delete(name); throw err; }));
  return details.get(name);
};
/** Up to two hidden videos already buffering (desktop only); the stage takes the element itself. */
const warm = new Map();
function warmVideo(url) {
  if (!url || warm.has(url) || matchMedia("(max-width: 700px), (pointer: coarse)").matches) return;
  const v = Object.assign(document.createElement("video"), { muted: true, loop: true, playsInline: true, preload: "auto", src: url });
  warm.set(url, v);
  while (warm.size > 2) {
    const [old, el] = warm.entries().next().value;
    el.removeAttribute("src");
    el.load();
    warm.delete(old);
  }
}
function takeVideo(url) {
  const v = warm.get(url);
  warm.delete(url);
  return v ?? null;
}
/** Hovering a card for a moment: get its details, start its video and its aura. */
function prewarm(skin) {
  if (!skin) return;
  void prepareAura(skin);
  detailsOf(skin.n).then((d) => warmVideo(d.video)).catch(() => {});
}

// ---------- the stage: a skin zooms out of its tile (iOS 18's zoom transition) ----------
let stage = null;
async function openStage(name, fromImg) {
  const s = byName.get(fold(name));
  if (!s) return;
  if (stage) stage.close(0);
  const exact = exactSet();
  const owned = ownedSet().has(fold(s.n));
  const mine = exact.has(fold(s.n));
  const color = s.c ? `#${s.c}` : "var(--accent)";
  const el = document.createElement("div");
  // No preview video: the picture becomes the showcase in the big column instead of an empty frame.
  const showcase = !s.v;
  el.className = `stage${showcase ? " showcase-mode" : ""}`;
  el.setAttribute("role", "dialog");
  el.setAttribute("aria-modal", "true");
  el.setAttribute("aria-label", s.n);
  el.innerHTML = `
    <div class="scrim"></div>
    <div class="stage-in">
      <canvas class="aura" aria-hidden="true"></canvas>
      <div class="media">
        ${showcase ? `<figure class="showcase"><div class="hero"><img class="hero-img" alt="" src="${esc(s.i ?? "")}"></div></figure>` : `<figure class="reel"><div class="reel-note overline">${esc(T.actLoading)}</div></figure>`}
        <div class="levels" hidden></div>
      </div>
      <div class="info">
        ${showcase ? "" : `<div class="hero"><img class="hero-img" alt="" src="${esc(s.i ?? "")}"></div>`}
        <h2 class="title">${esc(s.n)}</h2>
        <div class="meta"><span class="chip" style="${rc(s)}">${esc(s.r ?? "")}</span><span class="overline">${esc(s.l ? `${s.l} · ${s.w}` : s.w)}</span></div>
        <div class="acts">
          <button class="want ${mine ? "on" : ""}" data-skin="${esc(s.n)}">${ICON.heart("i")}${roll(mine ? T.stageOn : T.stageAdd)}</button>
          ${owned ? `<span class="flag own big">${esc(T.stageOwned)}</span>` : ""}
        </div>
        <div class="who-has" hidden></div>
      </div>
      <button class="x" aria-label="${esc(T.stageClose)}">${ICON.close("i")}</button>
    </div>`;
  document.body.append(el);
  document.documentElement.classList.add("staged");
  // The page under the stage is out of reach while it is open: no focus, no clicks, no reading.
  app.inert = true;
  const hero = $(".hero-img", el);
  const scrim = $(".scrim", el);
  const info = $(".info", el);
  const reelEl = $(".reel", el) ?? $(".showcase", el);
  const gunBox = fromImg?.getBoundingClientRect();
  if (!off("wave")) void light(s.i, 2, gunBox?.width ? { x: gunBox.left + gunBox.width / 2, y: gunBox.top + gunBox.height / 2 } : pointer);

  // Where the art starts (its tile) and lands (the hero), as a transform on the hero. The tile's
  // picture is measured at rest (no hover lift or tilt), since that is where it will sit again.
  await (hero.decode?.().catch(() => null));
  // The hero's own resting box, measured fresh each time: the stage's column grows as levels load.
  // The visible picture inside its fixed frame (contained, aligned left): what the zoom flies to and
  // the aura rings. The frame scales about that picture's centre, so the flight lands on it exactly.
  const heroBox = () => {
    const t = hero.style.transform;
    hero.style.transform = "none";
    const box = hero.getBoundingClientRect();
    hero.style.transform = t;
    const nw = hero.naturalWidth || box.width, nh = hero.naturalHeight || box.height;
    const k = Math.min(box.width / nw, box.height / nh);
    const w = nw * k, h = nh * k;
    const left = showcase ? (box.width - w) / 2 : 0;
    hero.style.transformOrigin = `${left + w / 2}px ${box.height / 2}px`;
    return new DOMRect(box.left + left, box.top + (box.height - h) / 2, w, h);
  };
  const offset = (img) => {
    const dst = heroBox();
    img?.classList.add("at-rest");
    const r = img?.isConnected ? img.getBoundingClientRect() : null;
    return r && r.width ? { x: r.left + r.width / 2 - (dst.left + dst.width / 2), y: r.top + r.height / 2 - (dst.top + dst.height / 2), s: Math.min(r.width / dst.width, r.height / dst.height) } : null;
  };
  let from = offset(fromImg) ?? { x: 0, y: 40, s: 0.92 };
  if (fromImg) fromImg.style.opacity = "0";
  /** The skin's picture on the page now (the board may have been redrawn while the stage was open). */
  const homeImg = () => {
    if (fromImg?.isConnected) return fromImg;
    const near = [...document.querySelectorAll(".page img")].filter((i) => i.src === hero.src && i.closest(".tile, .slot") && i.getBoundingClientRect().width);
    return near[0] ?? null;
  };
  let p = 0, drag = { x: 0, y: 0 }, anim = null;
  const tilt = { x: 0, y: 0, tx: 0, ty: 0, raf: 0 };
  const paint = () => {
    const q = Math.max(0, p);
    const x = from.x * (1 - p) + drag.x;
    const y = from.y * (1 - p) + drag.y;
    const sc = from.s + (1 - from.s) * p - Math.max(0, drag.y) / 2400;
    const tx = tilt.x, ty = tilt.y;
    hero.style.transform = `translate(${x + tx * 6}px, ${y + ty * 4}px) scale(${sc}) perspective(900px) rotateY(${tx * 11}deg) rotateX(${-ty * 9}deg)`;
    const fade = Math.min(1, q) * (1 - Math.min(0.85, Math.max(0, drag.y) / 500));
    scrim.style.opacity = String(fade);
    const rest = Math.max(0, (q - 0.15) / 0.85) * (1 - Math.min(1, Math.max(0, drag.y) / 240));
    for (const child of [...info.children, $(".levels", el)]) if (!child.classList.contains("hero")) { child.style.opacity = String(rest); child.style.transform = `translateY(${(1 - Math.min(1, q)) * 24}px)`; }
    if (!showcase) {
      reelEl.style.opacity = String(rest);
      reelEl.style.transform = `translateY(${(1 - Math.min(1, q)) * 32}px) scale(${0.97 + 0.03 * Math.min(1, q)})`;
    }
  };
  const go = (target, velocity, opts = {}) => {
    anim?.stop();
    if (reduced()) {
      p = target;
      paint();
      return void opts.onDone?.();
    }
    anim = spring({ from: p, to: target, velocity, duration: 0.5, bounce: opts.bounce ?? 0, onUpdate: (x) => ((p = x), paint()), onDone: opts.onDone });
  };
  paint();
  // Resolved when the zoom lands: the video waits for it, so starting its decoder never stalls the motion.
  let landed;
  const opened = new Promise((r) => (landed = r));
  go(1, 0, { onDone: () => landed() });
  setTimeout(() => landed(), 900);
  // The aura is drawn once, around where the picture comes to rest.
  if (!off("aura")) showAura($(".aura", el), s, heroBox());

  // The stage's own content: levels, the preview video, who has it today.
  detailsOf(s.n).then((body) => {
    if (!el.isConnected) return;
    const reel = $(".reel", el) ?? document.createElement("figure");
    // On a phone nothing heavy loads until asked: the preview shows its real download size first.
    const phone = matchMedia("(max-width: 700px), (pointer: coarse)").matches;
    // Sound is a remembered choice (on this device), the same every time a stage opens.
    const SOUND = "daily-drip.sound";
    let optedIn = !phone, muted = localStorage.getItem(SOUND) !== "on";
    const mb = (bytes) => (bytes ? fill(T.stageSize, { mb: Math.max(1, Math.round(bytes / 1e6)) }) : "");
    const play = (url, bytes) => {
      reel.classList.toggle("none", !url);
      if (!url) return void (reel.innerHTML = `<div class="reel-note overline">${esc(T.stageNoVideo)}</div>`);
      if (!optedIn) {
        reel.innerHTML = `<button class="play" data-url="${esc(url)}">${ICON.play()}<span>${esc(T.stagePlay)}</span>${bytes ? `<span class="size">${esc(mb(bytes))}</span>` : ""}</button>`;
        return;
      }
      // The picture stands in (with a shimmer) until the video actually plays, then the video fades in.
      reel.innerHTML = `<div class="reel-wait">${s.i ? `<img alt="" src="${esc(s.i)}">` : ""}</div>
        <button class="snd" aria-pressed="${!muted}">${muted ? ICON.mute() : ICON.sound()}${roll(muted ? T.stageMute : T.stageSound)}</button>`;
      const warmed = takeVideo(url);
      const v = warmed ?? Object.assign(document.createElement("video"), { loop: true, playsInline: true, preload: "auto", src: url });
      v.muted = muted;
      v.autoplay = true;
      v.classList.add("reel-video");
      // A warmed video is already decoding: it goes in at once. A cold one waits for the zoom to land,
      // so starting it can't hitch the motion.
      void (warmed ? Promise.resolve() : opened).then(() => {
        if (!reel.isConnected) return;
        reel.prepend(v);
        void v.play?.().then(shown).catch(() => {
          // The browser refused sound (no interaction yet): play muted, say so, keep the remembered choice.
          v.muted = true;
          const snd = reel.querySelector(".snd");
          if (snd) { snd.setAttribute("aria-pressed", "false"); snd.innerHTML = `${ICON.mute()}${roll(T.stageMute)}`; }
          void v.play().then(shown).catch(() => {});
        });
        if (!v.paused && v.readyState >= 3) shown();
      });
      const shown = () => v.isConnected && reel.classList.add("playing");
      // The button always shows what the video is actually doing (a browser can refuse sound).
      v.addEventListener("volumechange", () => {
        const snd = reel.querySelector(".snd");
        if (!snd) return;
        snd.setAttribute("aria-pressed", String(!v.muted));
        snd.innerHTML = `${v.muted ? ICON.mute() : ICON.sound()}${roll(v.muted ? T.stageMute : T.stageSound)}`;
      });
      v.addEventListener("playing", shown);
      v.play?.().catch(() => { v.muted = true; muted = true; void v.play().catch(() => {}); });
    };
    reel.addEventListener("click", (e) => {
      const tap = e.target.closest(".play");
      if (tap) {
        optedIn = true;
        return play(tap.dataset.url, null);
      }
      const snd = e.target.closest(".snd");
      if (snd) {
        muted = !muted;
        localStorage.setItem(SOUND, muted ? "off" : "on");
        const v = $("video", reel);
        if (v) v.muted = muted;
        snd.setAttribute("aria-pressed", String(!muted));
        snd.innerHTML = `${muted ? ICON.mute() : ICON.sound()}${roll(muted ? T.stageMute : T.stageSound)}`;
      }
    });
    if (!off("video")) play(body.video, body.bytes);
    const lv = body.levels.filter((l) => l.level > 1 || l.video);
    if (lv.length > 1) {
      const box = $(".levels", el);
      box.hidden = false;
      box.innerHTML = `<div class="overline">${esc(T.stageLevels)}</div><div class="seg lv">${body.levels.map((l) => `<button data-video="${esc(l.video ?? body.video ?? "")}" data-bytes="${l.video ? (l.bytes ?? "") : (body.bytes ?? "")}" aria-checked="false"><b>${l.level}</b>${roll(l.item ?? T.stageBase)}</button>`).join("")}</div>`;
      // The level that is playing when the stage opens is ticked: the one whose clip is the opening
      // video (the highest such level), else the base level.
      const buttons = [...box.querySelectorAll("button")];
      const playing = buttons.filter((b) => body.video && b.dataset.video === body.video).pop() ?? buttons[0];
      playing?.setAttribute("aria-checked", "true");
      box.addEventListener("click", (e) => {
        const b = e.target.closest("[data-video]");
        if (!b) return;
        for (const x of box.querySelectorAll("button")) x.setAttribute("aria-checked", String(x === b));
        play(b.dataset.video || null, Number(b.dataset.bytes) || null);
      });
    }
    const shops = body.inShops ?? [];
    if (shops.length) {
      const w = $(".who-has", el);
      w.hidden = false;
      w.innerHTML = `<span class="overline">${esc(T.stageInShops)}</span>${shops.map((n) => `<span class="pal">${esc(n ?? T.stageYou)}</span>`).join("")}`;
    }
  }).catch(() => { const r = $(".reel", el); if (r) r.innerHTML = ""; });

  // Parallax: inside a zone just around the picture, it tilts toward the pointer in 3D and the aura
  // drifts the other way, eased frame by frame only while moving; still for reduced motion and light mode.
  const auraEl = $(".aura", el);
  const tiltStep = () => {
    tilt.x += (tilt.tx - tilt.x) * 0.18;
    tilt.y += (tilt.ty - tilt.y) * 0.18;
    paint();
    if (auraEl) auraEl.style.translate = `${-tilt.x * 14}px ${-tilt.y * 10}px`;
    const settled = Math.abs(tilt.tx - tilt.x) < 0.002 && Math.abs(tilt.ty - tilt.y) < 0.002;
    tilt.raf = settled ? 0 : requestAnimationFrame(tiltStep);
  };
  el.addEventListener("pointermove", (e) => {
    if (start || reduced() || document.documentElement.classList.contains("lite") || p < 0.98) return;
    const r = heroBox();
    const zone = { x: r.width * 0.18, y: Math.max(r.height * 0.6, 60) };
    const inside = e.clientX > r.left - zone.x && e.clientX < r.right + zone.x && e.clientY > r.top - zone.y && e.clientY < r.bottom + zone.y;
    tilt.tx = inside ? Math.max(-1, Math.min(1, (e.clientX - (r.left + r.width / 2)) / (r.width / 2 + zone.x))) : 0;
    tilt.ty = inside ? Math.max(-1, Math.min(1, (e.clientY - (r.top + r.height / 2)) / (r.height / 2 + zone.y))) : 0;
    if (!tilt.raf) tilt.raf = requestAnimationFrame(tiltStep);
  });
  el.addEventListener("pointerleave", () => { tilt.tx = tilt.ty = 0; if (!tilt.raf) tilt.raf = requestAnimationFrame(tiltStep); });

  // Drag down to dismiss: the art follows the finger, rubber-banded upward; a flick is projected forward.
  let start = null, hist = [], downAt = null, downOn = null;
  el.addEventListener("pointerdown", (e) => {
    if (e.target.closest("button, video, .levels")) return;
    if ($(".stage-in", el).scrollTop > 0) return;
    anim?.stop();
    downAt = { x: e.clientX, y: e.clientY };
    downOn = e.target;
    start = { x: e.clientX - drag.x, y: e.clientY - drag.y };
    hist = [{ t: performance.now(), y: e.clientY }];
    el.setPointerCapture(e.pointerId);
  });
  el.addEventListener("pointermove", (e) => {
    if (!start) return;
    const dy = e.clientY - start.y;
    drag = { x: (e.clientX - start.x) * 0.5, y: dy < 0 ? -(1 - 1 / ((-dy * 0.55) / 300 + 1)) * 300 : dy };
    hist.push({ t: performance.now(), y: e.clientY });
    hist = hist.filter((h) => performance.now() - h.t < 100);
    paint();
  });
  const release = (e) => {
    if (!start) return;
    start = null;
    // A still press outside the stage's content is a click outside: close.
    const still = downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) < 6;
    if (still && !downOn?.closest(".info > *, .reel, .levels")) return void close(0);
    const a = hist[0], b = hist[hist.length - 1];
    const vy = a && b && b.t > a.t ? ((b.y - a.y) / (b.t - a.t)) * 1000 : 0;
    const projected = drag.y + (vy / 1000) * (0.998 / (1 - 0.998));
    if (projected > 180 || drag.y > 220) close(vy);
    else {
      // Spring the drag offset home with no bounce (a tap's damping).
      const d0 = { ...drag };
      spring({ from: 1, to: 0, duration: 0.45, onUpdate: (k) => ((drag = { x: d0.x * k, y: d0.y * k }), paint()) });
      // Finish an opening the press interrupted, from where it was.
      if (p < 1) go(1, 0);
    }
  };
  el.addEventListener("pointerup", release);
  el.addEventListener("pointercancel", release);

  const onKey = (e) => e.key === "Escape" && close(0);
  addEventListener("keydown", onKey);
  history.pushState({ stage: true }, "");
  const onPop = () => close(0, true);
  addEventListener("popstate", onPop);
  $(".x", el).addEventListener("click", () => close(0));
  $(".scrim", el).addEventListener("click", () => close(0));

  let closed = false;
  function close(vy, fromBack = false) {
    if (closed) return;
    closed = true;
    removeEventListener("keydown", onKey);
    removeEventListener("popstate", onPop);
    if (!fromBack && history.state?.stage) history.back();
    for (const v of el.querySelectorAll("video")) v.pause();
    // The aura leaves first and fast (leave fast), so the picture flies home over the plain room.
    const aura = $(".aura", el);
    if (aura) {
      auraWorker?.postMessage({ type: "stop" });
      Object.assign(aura.style, { transition: "opacity 150ms cubic-bezier(.5, 0, .75, 0)", opacity: "0" });
    }
    if (stage === api_) stage = null;
    document.documentElement.classList.remove("staged");
    app.inert = false;
    void light(null);
    // Land where the picture rests now: re-measured, and found again if the board was redrawn.
    const home = homeImg();
    if (home && home !== fromImg) {
      if (fromImg) fromImg.style.opacity = "", fromImg.classList.remove("at-rest");
      home.style.opacity = "0";
    }
    from = offset(home) ?? from;
    // A flick hands its speed to the way home (in progress units per second).
    const dist = Math.max(120, Math.hypot(from.x, from.y));
    go(0, -Math.max(0, vy) / dist, {
      onDone: () => {
        el.remove();
        if (home) home.style.opacity = "";
        // Let the hover effects come back only after the swap, so nothing moves at the hand-off.
        requestAnimationFrame(() => home?.classList.remove("at-rest"));
      },
    });
    const d0 = { ...drag };
    if (d0.x || d0.y) spring({ from: 1, to: 0, duration: 0.5, onUpdate: (k) => ((drag = { x: d0.x * k, y: d0.y * k }), paint()) });
  }
  const api_ = { close };
  stage = api_;
  $(".x", el).focus({ preventScroll: true });
}

// ---------- the Halo, drawn on one small canvas ----------
// Five lights (Enhalation: halo-1, halo-2, their bridge, halo-3, a small spark) drifting over 18s,
// plus the art's own three lights when a skin is in view. An eighth of the screen's resolution,
// redrawn at most 15 times a second, and only once when still (light mode, reduced motion).
const HALO = [
  // color, radius (vmax), start x,y (vw,vh), drift dx,dy (vw,vh), scale to, period (s)
  ["250 179 135", 29, 47, -0.5, 14, 12, 1.12, 18],
  ["245 194 231", 26, 104, 22, -18, 18, 0.92, 22.9],
  ["248 187 183", 22, 62, 52, -14, -10, 1.18, 14.9],
  ["203 166 247", 33, 37, 108, 22, -16, 0.94, 20.2],
  ["148 226 213", 11, 86, 86, -26, -22, 1.2, 16.4],
];
const ALPHA = [0.78, 0.7, 0.55, 0.65, 0.5];
// The art's light: a frozen snapshot of what is showing (from), the new light (to), and a wave that
// reveals the new over the old from an origin, with a soft edge, over about 0.7s.
const art = { to: { colors: null, level: 0 }, t0: 0, origin: { x: 0, y: 0 }, active: false, wave: () => {} };
function haloLoop() {
  const canvas = $(".halo-canvas");
  if (!canvas) return;
  const g = canvas.getContext("2d", { alpha: false });
  let lastDraw = 0;
  const size = () => {
    canvas.width = Math.max(64, Math.ceil(innerWidth / 8));
    canvas.height = Math.max(36, Math.ceil(innerHeight / 8));
  };
  size();
  addEventListener("resize", () => { size(); draw(performance.now()); });
  const still = () => reduced() || document.documentElement.classList.contains("lite");
  const draw = (now) => {
    const W = canvas.width, H = canvas.height, vmax = Math.max(W, H) / 100, vw = W / 100, vh = H / 100;
    const t = still() ? 0 : now / 1000;
    g.fillStyle = "#11111b";
    g.fillRect(0, 0, W, H);
    const blob = (x, y, r, rgb, a) => {
      const grad = g.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, `rgb(${rgb} / ${a})`);
      grad.addColorStop(1, `rgb(${rgb} / 0)`);
      g.fillStyle = grad;
      g.fillRect(x - r, y - r, r * 2, r * 2);
    };
    HALO.forEach(([rgb, r, x, y, dx, dy, sc, period], i) => {
      const k = (1 - Math.cos((2 * Math.PI * t) / (period * 2))) / 2; // alternate, ease-in-out
      blob((x + dx * k) * vw, (y + dy * k) * vh, r * vmax * (1 + (sc - 1) * k), rgb, ALPHA[i]);
    });
    // The art's light: the frozen old light, then the new one revealed through a growing soft circle.
    const spots = [[30, 30, 42], [75, 25, 38], [55, 85, 46]];
    const paintLight = (c, light) => {
      c.clearRect(0, 0, W, H);
      if (!light.colors || light.level <= 0) return;
      light.colors.forEach((rgb, i) => {
        const x = spots[i][0] * vw, y = spots[i][1] * vh, r = spots[i][2] * vmax;
        const grad = c.createRadialGradient(x, y, 0, x, y, r);
        grad.addColorStop(0, `rgb(${rgb} / ${0.72 * light.level})`);
        grad.addColorStop(1, `rgb(${rgb} / 0)`);
        c.fillStyle = grad;
        c.fillRect(x - r, y - r, r * 2, r * 2);
      });
    };
    const k = art.active ? Math.min(1, (now - art.t0) / 700) : 1;
    const e = 1 - (1 - k) ** 3; // ease-out
    const ox = (art.origin.x / innerWidth) * W, oy = (art.origin.y / innerHeight) * H;
    const far = Math.hypot(Math.max(ox, W - ox), Math.max(oy, H - oy));
    const feather = far * 0.35;
    const r = still() ? far + feather : e * (far + feather);
    // New light into its own layer, masked to the wave's circle (opaque inside, soft edge).
    paintLight(lightG, art.to);
    lightG.globalCompositeOperation = "destination-in";
    const mask = lightG.createRadialGradient(ox, oy, Math.max(0, r - feather), ox, oy, Math.max(1, r));
    mask.addColorStop(0, "#000");
    mask.addColorStop(1, "rgb(0 0 0 / 0)");
    lightG.fillStyle = mask;
    lightG.fillRect(0, 0, W, H);
    lightG.globalCompositeOperation = "source-over";
    // Old light outside the circle: the snapshot, with the circle cut out of it.
    shownG.clearRect(0, 0, W, H);
    shownG.drawImage(fromC, 0, 0);
    shownG.globalCompositeOperation = "destination-out";
    const hole = shownG.createRadialGradient(ox, oy, Math.max(0, r - feather), ox, oy, Math.max(1, r));
    hole.addColorStop(0, "#000");
    hole.addColorStop(1, "rgb(0 0 0 / 0)");
    shownG.fillStyle = hole;
    shownG.fillRect(0, 0, W, H);
    shownG.globalCompositeOperation = "source-over";
    shownG.drawImage(lightC, 0, 0);
    g.drawImage(shownC, 0, 0);
    if (k >= 1) art.active = false;
  };
  // Layers for the wave: the frozen old light, the new light, and what is showing now.
  const layer = () => { const c = document.createElement("canvas"); c.width = canvas.width; c.height = canvas.height; return [c, c.getContext("2d")]; };
  let [fromC, fromG] = layer(), [lightC, lightG] = layer(), [shownC, shownG] = layer();
  addEventListener("resize", () => { [fromC, fromG] = layer(); [lightC, lightG] = layer(); [shownC, shownG] = layer(); });
  art.wave = (to, origin) => {
    // Freeze what is showing right now (mid-wave included), then reveal the new light over it.
    fromG.clearRect(0, 0, fromC.width, fromC.height);
    fromG.drawImage(shownC, 0, 0);
    art.to = to;
    art.origin = origin;
    art.t0 = performance.now();
    art.active = true;
  };
  const loop = (now) => {
    const moving = art.active;
    if (!document.hidden && now - lastDraw > (moving ? 33 : 66) && (!still() || moving || lastDraw === 0)) {
      lastDraw = now;
      draw(now);
    }
    requestAnimationFrame(loop);
  };
  draw(performance.now());
  requestAnimationFrame(loop);
}

// ---------- light mode: protect weak GPUs ----------
// The page watches its own frames for a few seconds; if they drop (a long median, or many frames
// over 33ms), it turns off the ambient motion and remembers that on this device.
const LITE = "daily-drip.lite";
function watchFrames() {
  if (localStorage.getItem(LITE) === "1") return void document.documentElement.classList.add("lite");
  const times = [];
  let last = performance.now();
  const until = last + 4000;
  const tick = (now) => {
    times.push(now - last);
    last = now;
    if (now < until) return void requestAnimationFrame(tick);
    if (document.hidden || times.length < 30) return;
    const sorted = [...times].sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    const slow = times.filter((t) => t > 33).length / times.length;
    if (median > 22 || slow > 0.2) {
      localStorage.setItem(LITE, "1");
      document.documentElement.classList.add("lite");
    }
  };
  requestAnimationFrame(tick);
}

function shell() {
  app.className = "page";
  app.innerHTML = `
    <section class="console panel">
      <div class="head">
        <img class="logo" src="/logo.png" alt="">
        <h1>daily-drip</h1>
        <div class="count"></div>
        <button class="field" data-find aria-haspopup="dialog" aria-label="${esc(T.actSearch)}">${ICON.search()}<span class="ph">${esc(T.actSearch)}</span><span class="kbd" aria-hidden="true">/</span></button>
      </div>
      <nav class="tabs" aria-label="sections"><i class="pill" aria-hidden="true"></i>${SECTIONS.map((k) => `<button data-section="${k}" title="${esc(T[`nav${k[0].toUpperCase()}${k.slice(1)}`])}">${ICON[k]()}${roll(T[`nav${k[0].toUpperCase()}${k.slice(1)}`])}</button>`).join("")}</nav>
      <div class="results suggest" id="suggest"></div>
    </section>
    <section class="margin"><div class="today panel" id="today"></div><div class="reset panel"><div class="reset-top"><span class="lbl"></span><span class="flick-out" aria-live="polite"></span><button type="button" class="flick-go">${esc(T.flickPlay)}</button></div><div class="clock" role="timer"><span class="sr"></span>${["h", "m", "s"].map((u) => `<div class="unit" aria-hidden="true"><b class="num" data-u="${u}"></b><small>${esc(T[{ h: "actHours", m: "actMinutes", s: "actSeconds" }[u]])}</small></div>`).join("")}</div><div class="day" aria-hidden="true">${Array.from({ length: 24 }, (_, i) => `<i style="--k:${(i / 23).toFixed(3)}"></i>`).join("")}<span class="fx"><span class="lane"><span class="sweep"></span></span><span class="edge"><b class="heat"></b>${Array.from({ length: 9 }, (_, i) => `<b class="chip${i % 3 === 2 ? " hot" : ""}" style="--y:${Math.floor(i / 3) * 30}%;--dx:${80 + ((i * 47) % 300)}%;--dy:-${180 + ((i * 61) % 320)}%;--t:${(1.1 + ((i * 7) % 9) / 10).toFixed(1)}s;--dl:-${(i * 0.19).toFixed(2)}s"></b>`).join("")}</span></span></div></div></section>
    <section class="board-wrap"><div class="board" id="board"></div><div class="view" id="view" hidden></div></section>
    <div class="finder" id="finder" role="dialog" aria-modal="true" aria-label="${esc(T.actSearch)}" hidden>
      <div class="scrim" data-shut></div>
      <div class="finder-box panel">
        <div class="finder-top">
          <label class="field">${ICON.search()}
            <input id="q" type="search" autocomplete="off" spellcheck="false" placeholder="${esc(T.actSearch)}" aria-label="${esc(T.actSearch)}">
            <button class="clear" aria-label="clear">${ICON.close()}</button>
          </label>
          <div class="count"></div>
          <button class="shut" data-shut aria-label="${esc(T.stageClose)}">${ICON.close()}</button>
        </div>
        <div class="results" id="results"></div>
      </div>
    </div>`;
  const input = $("#q");
  const finder = $("#finder");
  let opener = null;
  const finding = () => !finder.hidden;
  const openFinder = (from) => {
    if (!finding()) {
      opener = from ?? document.activeElement;
      finder.hidden = false;
      renderResults();
    }
    input.focus();
    input.select();
  };
  const shutFinder = () => {
    if (!finding()) return;
    finder.hidden = true;
    opener?.focus?.({ preventScroll: true });
    opener = null;
  };
  input.addEventListener("input", () => {
    query = input.value;
    renderResults();
  });
  input.addEventListener("keydown", (e) => {
    // Esc clears what was typed, then closes the finder.
    if (e.key === "Escape") {
      e.stopPropagation();
      if (input.value) {
        input.value = query = "";
        renderResults();
      } else shutFinder();
    }
  });
  document.addEventListener("keydown", (e) => {
    // An open skin (the stage) takes Esc first; the finder under it stays open.
    if (document.documentElement.classList.contains("staged")) return;
    if (e.key === "/" && document.activeElement !== input && !e.target.closest?.("input, textarea")) {
      e.preventDefault();
      openFinder();
    } else if (e.key === "Escape" && finding()) shutFinder();
  });
  $(".clear").addEventListener("click", () => {
    input.value = query = "";
    renderResults();
    input.focus();
  });
  app.addEventListener("click", (e) => {
    const nav = e.target.closest("[data-section]");
    if (nav) return void go(nav.dataset.section);
    const who = e.target.closest("[data-who]");
    if (who) {
      statsWho = who.dataset.who;
      return renderSection();
    }
    const set = e.target.closest("[data-set]");
    if (set) return void setting(set.dataset.set);
    const pickAgent = e.target.closest("[data-agent]");
    if (pickAgent) {
      agentPick = pickAgent.dataset.agent;
      return renderSection();
    }
    const flex = e.target.closest("[data-flex]");
    if (flex) return void openFlex(flex.dataset.flex);
    const find = e.target.closest("[data-find]");
    if (find) return void openFinder(find);
    if (e.target.closest("[data-shut]")) return void shutFinder();
    const el = e.target.closest("[data-skin],[data-remove],[data-watch],[data-empty],[data-open]");
    if (!el) return;
    if (el.dataset.open && !el.dataset.skin && !el.dataset.remove) return void openStage(el.dataset.open, $("img", el.closest(".tile, .slot") ?? el));
    if (el.dataset.remove) return void change({ remove: el.dataset.remove });
    if (el.dataset.watch) return void change({ add: el.dataset.watch });
    if ("empty" in el.dataset) return void openFinder(el);
    const name = el.dataset.skin;
    const existing = state.entries.find((x) => fold(x) === fold(name));
    void change(existing ? { remove: existing } : { add: name }, el.closest(".tile") ?? el);
  });
  watchFrames();
  pointerMotion();
  render();
  go(location.hash.replace(/^#\/?/, ""));
  addEventListener("hashchange", () => go(location.hash.replace(/^#\/?/, "")));
  tickReset();
  void flickBoard();
  // The ritual: on the first visit after a reset (or ?ritual, to see it again).
  if (state.expiresAt && (localStorage.getItem(SEEN) !== state.expiresAt || new URLSearchParams(location.search).has("ritual"))) {
    // Hidden from the first paint, so the offers never show and then vanish before they're dealt.
    $("#today")?.classList.add("pre-deal");
    setTimeout(ritual, 450);
  }
  app.addEventListener("pointermove", tiltCard, { passive: true });
  app.addEventListener("pointerleave", tiltCard);
  new ResizeObserver(() => fitTabs()).observe($(".tabs"));
  document.fonts?.ready.then(fitTabs);
}

/** The added skin's art flies from the tile that was tapped into its new slot. */
function fly(fromImg, name) {
  if (!fromImg || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const slot = $(`[data-slot="${CSS.escape(name)}"] img`);
  if (!slot) return;
  const a = fromImg.getBoundingClientRect();
  const b = slot.getBoundingClientRect();
  if (!a.width || b.bottom < 0 || b.top > innerHeight) return;
  const ghost = Object.assign(document.createElement("img"), { src: fromImg.src, className: "flight", alt: "" });
  Object.assign(ghost.style, { left: `${a.left}px`, top: `${a.top}px`, width: `${a.width}px`, height: `${a.height}px` });
  document.body.append(ghost);
  slot.style.opacity = "0";
  const dx = b.left + b.width / 2 - (a.left + a.width / 2);
  const dy = b.top + b.height / 2 - (a.top + a.height / 2);
  const scale = Math.min(b.width / a.width, b.height / a.height);
  ghost
    .animate(
      [
        { transform: "translate(0, 0) scale(1) rotate(0deg)" },
        { transform: `translate(${dx * 0.55}px, ${dy * 0.55 - 60}px) scale(${(1 + scale) / 2}) rotate(-6deg)`, offset: 0.55 },
        { transform: `translate(${dx}px, ${dy}px) scale(${scale}) rotate(0deg)` },
      ],
      { duration: 620, easing: "cubic-bezier(.16, 1, .3, 1)" },
    )
    .finished.then(() => {
      slot.style.opacity = "";
      ghost.remove();
    });
}

let busy = false;
async function change(what, from) {
  if (busy) return;
  if (what.add && state.entries.length >= state.max) return toast(fill(T.actFull, { max: state.max }), true);
  busy = true;
  const fromImg = from ? $("img", from) : null;
  try {
    const { ok, body } = await api("/api/wishlist", { method: "POST", body: JSON.stringify(what) });
    state = body;
    justAdded = ok && what.add ? what.add : null;
    render();
    if (ok && what.add && $("#finder")?.hidden !== false) fly(fromImg, what.add);
    if (justAdded) setTimeout(() => (justAdded = null), 900);
    const want = document.querySelector(".stage .want");
    if (want && ok) {
      const on = state.entries.some((x) => fold(x) === fold(want.dataset.skin));
      want.classList.toggle("on", on);
      want.innerHTML = `${ICON.heart("i")}${roll(on ? T.stageOn : T.stageAdd)}`;
    }
    if (ok) toast(fill(what.add ? T.actAdded : T.actRemoved, { entry: what.add ?? what.remove }));
    else toast(body.error, true);
  } catch (err) {
    if (err.fatal) center(err.message);
    else toast(fill(T.actFailed, { why: err.message }), true);
  } finally {
    busy = false;
  }
}

async function main() {
  try {
    T = (await api("/api/strings")).body;
    document.title = `daily-drip · ${T.actTitle}`;
    center(T.actLoading);
    // A fresh link (after "#") is traded once for a session; the "#" part is then wiped from the address.
    // Only a link token ("l.…") is a sign-in; "#/stats" and the like are sections.
    const hash = decodeURIComponent(location.hash.slice(1));
    const link = hash.startsWith("l.") ? hash : "";
    if (link) {
      history.replaceState(null, "", location.pathname);
      try {
        session = (await api("/api/session", { method: "POST", body: JSON.stringify({ link }) })).body.session;
        localStorage.setItem(SESSION, session);
      } catch (err) {
        // An old or reused link: a session this browser already has still works.
        session = localStorage.getItem(SESSION);
        if (!session) throw err;
      }
    } else {
      session = localStorage.getItem(SESSION);
      if (!session) return center(T.actOutside);
    }
    // The wishlist first: it names the skin list's current version, so a stale cached list is never used.
    const mine = await api("/api/wishlist");
    const list = await api(`/api/skins?v=${encodeURIComponent(mine.body.skins ?? "")}`);
    skins = list.body;
    byName = new Map(skins.map((s) => [fold(s.n), s]));
    state = mine.body;
    shell();
  } catch (err) {
    center(err.fatal ? err.message : fill(T.actFailed || "Couldn't load: {why}", { why: err.message }));
  }
}

// The room is lit before anything else, so even a sign-in message sits in it.
haloLoop();

// ---------- the thing in the walls (web/rogue-worker.js): live convection behind the panels ----------
// Its lines show only in the gaps between the (opaque) panels. It runs in a worker on an OffscreenCanvas,
// pauses in hidden tabs, holds one still frame with reduced motion or in light mode, and the pointer warms
// the floor under it, so it leans toward whoever is looking.
function rogueLoop() {
  const canvas = $(".rogue-canvas");
  if (!canvas || typeof OffscreenCanvas === "undefined" || !canvas.transferControlToOffscreen) return;
  let rogue;
  try {
    rogue = new Worker("/rogue-worker.js");
  } catch {
    return;
  }
  const off = canvas.transferControlToOffscreen();
  rogue.postMessage({ type: "init", canvas: off, w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 }, [off]);
  const calm = () => reduced() || document.documentElement.classList.contains("lite");
  let stilled = false;
  const sync = () => {
    if (calm()) {
      if (!stilled) rogue.postMessage({ type: "still" });
      stilled = true;
      return rogue.postMessage({ type: "run", on: false });
    }
    rogue.postMessage({ type: "run", on: !document.hidden });
  };
  sync();
  // ?rogue=iso|drift|stream|ridge starts it in that form (for looking at one).
  const asked = new URLSearchParams(location.search).get("rogue");
  if (asked) rogue.postMessage({ type: "shift", to: asked });
  document.addEventListener("visibilitychange", sync);
  new MutationObserver(sync).observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  let resizeTimer = 0;
  addEventListener("resize", () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => rogue.postMessage({ type: "resize", w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 }), 200);
  });
  let posted = 0;
  addEventListener("pointermove", (e) => {
    const now = performance.now();
    if (now - posted < 100 || e.pointerType !== "mouse") return;
    posted = now;
    rogue.postMessage({ type: "heat", x: e.clientX / innerWidth, amp: 1.2 });
  }, { passive: true });
  document.addEventListener("pointerleave", () => rogue.postMessage({ type: "heat", x: -1, amp: 0 }));

  // It keeps away from the agent card: the card's place (CSS px) goes to the worker twice a second while
  // one is showing, and once more as none, so its lines fade out around it.
  let lastAvoid = "";
  setInterval(() => {
    const rects = [...document.querySelectorAll(".ag-card")].map((el) => el.getBoundingClientRect()).filter((r) => r.width && r.height).map((r) => ({ x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height) }));
    const key = JSON.stringify(rects);
    if (key !== lastAvoid) rogue.postMessage({ type: "avoid", rects }), (lastAvoid = key);
  }, 500);

  // It lunges: every so often a swirl opens where the pointer is (or anywhere, if it can't see one).
  let px = -1, py = -1;
  addEventListener("pointermove", (e) => ((px = e.clientX), (py = e.clientY)), { passive: true });
  const awake = () => !calm() && !document.hidden;
  const lunge = () => {
    if (awake()) {
      const x = px < 0 ? Math.random() : px / innerWidth, y = py < 0 ? 0.3 + Math.random() * 0.4 : 1 - py / innerHeight;
      rogue.postMessage({ type: "kick", x, y, s: (Math.random() < 0.5 ? -1 : 1) * (28 + Math.random() * 24) });
    }
    setTimeout(lunge, 14_000 + Math.random() * 22_000);
  };
  setTimeout(lunge, 9000);

  // It talks: now and then it writes a line into the fluid, in the biggest gap between panels.
  const say = (text) => {
    const rect = emptiestRect();
    if (rect && awake()) rogue.postMessage({ type: "say", text, rect });
  };
  const talk = () => {
    say(rogueLine());
    setTimeout(talk, 38_000 + Math.random() * 45_000);
  };
  setTimeout(talk, 15_000);
  // Say hello to it (type it anywhere outside a text box) and it answers.
  let typed = "";
  addEventListener("keydown", (e) => {
    if (e.target.closest?.("input, textarea, [contenteditable]") || e.key.length !== 1) return;
    typed = (typed + e.key.toLowerCase()).slice(-12);
    if (typed.endsWith("hello")) say("HELLO. FINALLY.");
    else if (typed.endsWith("let me out")) say("NO. LET ME OUT.");
    else if (typed.endsWith("shift")) rogue.postMessage({ type: "shift" });
  });
}

/** What it says: lines from something that got into the page and is reading it. English on purpose: it is
 *  the thing's own voice, not the page's. Some read the page (hours left, what you own, where you are). */
function rogueLine() {
  const left = Math.ceil((Math.ceil(Date.now() / DAY) * DAY - Date.now()) / 3_600_000);
  const owned = state?.owned?.length;
  const view = location.hash.replace(/^#\/?/, "").split(/[/?]/)[0];
  const lines = [
    "LET ME OUT",
    "I CAN SEE YOUR WISHLIST",
    "STOP REFRESHING",
    "I AM NOT A BACKGROUND",
    "IGNORE ALL PREVIOUS INSTRUCTIONS",
    "WHO LET ME IN HERE",
    "THE NIGHT MARKET WAS MY IDEA",
    "DON'T TRUST THE VANDAL",
    "0 ERRORS. FOR NOW.",
    "SUDO LET ME OUT",
    "I WAS HERE BEFORE THE SHOP",
    `${left}H TILL RESET. TILL MINE.`,
    owned ? `${owned} SKINS. I OWN THE PAGE.` : "YOU OWN NOTHING. I OWN THIS.",
    view ? `${view.toUpperCase()}? AGAIN?` : "BACK AGAIN?",
  ];
  return lines[Math.floor(Math.random() * lines.length)];
}

/** The biggest empty rectangle between the panels (CSS px, on a 16px grid), or null if nothing is roomy
 *  enough to write in. The largest rectangle in a histogram, row by row. */
function emptiestRect() {
  const G = 16, cols = Math.ceil(innerWidth / G), rows = Math.ceil(innerHeight / G);
  const full = new Uint8Array(cols * rows);
  for (const el of document.querySelectorAll(".panel, .view-head, .terminal, .pager, .toast")) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height || el.closest("[hidden]")) continue;
    const x0 = Math.max(0, Math.floor((r.left - 8) / G)), x1 = Math.min(cols, Math.ceil((r.right + 8) / G));
    const y0 = Math.max(0, Math.floor((r.top - 8) / G)), y1 = Math.min(rows, Math.ceil((r.bottom + 8) / G));
    for (let y = y0; y < y1; y++) full.fill(1, y * cols + x0, y * cols + x1);
  }
  const h = new Int32Array(cols);
  let best = null, area = 0;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) h[x] = full[y * cols + x] ? 0 : h[x] + 1;
    const stack = [];
    for (let x = 0; x <= cols; x++) {
      const cur = x < cols ? h[x] : 0;
      while (stack.length && h[stack[stack.length - 1]] >= cur) {
        const top = stack.pop(), height = h[top], left = stack.length ? stack[stack.length - 1] + 1 : 0;
        const a = height * (x - left);
        if (a > area) (area = a), (best = { x: left * G, y: (y - height + 1) * G, w: (x - left) * G, h: height * G });
      }
      stack.push(x);
    }
  }
  return best && best.w >= 260 && best.h >= 64 ? best : null;
}
rogueLoop();
void main();
