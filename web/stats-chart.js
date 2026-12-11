// stats-chart.js: the crew's form as a room you can turn.
//
// Not a line chart. Every match the crew played sits in a 3D box: ACS is height, K/D runs across (a log
// scale, 1.0 in the middle), and time runs in depth, newest nearest. Each player is a strand: the path
// of their form (a running average of ACS and K/D), with every match hung on it as a square bead,
// filled for a win, a rim for a loss, split for a draw. Nights of play are squared gates the strands
// pass through, dated. Matches the crew played together share a depth, so their beads are joined by a
// hairline. The fourth axis is the turn: head-on ("Now") the past shrinks into the gates and the
// nearest, biggest heads are who's in form; turned side-on ("Over time") the same box is ACS over time,
// match by match. Dragging turns it, the buttons swing it, arrow keys walk the matches. A few drifters
// run along each strand from past to present (the thing in the walls' drifters, carrying time's
// direction); they stop off-screen, in hidden tabs, with reduced motion and in html.lite, where one
// still frame is drawn instead. A rail beside it ranks the crew by form, with the trend and last five.
//
// mountStatsChart(el, rows, players, opts) -> { update(rows, filter), view(name), destroy() }
//   el       an empty element (the app's <figure class="chart panel">)
//   rows     MatchRow[] from /api/stats (src/matchLog.ts)
//   players  [{ puuid, name, color }] in the app's order (keeps PLAYER_COLORS); missing ones get colours
//   opts     { filter: "all" | puuid, view: "now" | "run", max: 40, t: {strings}, locale, onPick(puuid) }

const PALETTE = ["#fab387", "#cba6f7", "#94e2d5", "#f5c2e7", "#89dceb", "#a6e3a1", "#f9e2af", "#eba0ac"];
const VIEWS = { now: { yaw: 0.62, pitch: 0.13 }, run: { yaw: Math.PI / 2, pitch: 0.07 } };
const T0 = {
  now: "Form · ACS up, K/D across, newest nearest",
  run: "ACS, match by match",
  viewNow: "Now",
  viewRun: "Over time",
  win: "Win",
  loss: "Loss",
  draw: "Draw",
  rail: "Form now",
  label: "Match chart",
  keys: "Arrow keys step through matches, up and down switch player, Escape leaves.",
  acs: "ACS",
  kd: "K/D",
  hs: "HS",
};
const NIGHT_GAP_H = 5; // hours between matches that start a new night
const ALPHA = 0.38; // how fast form follows a single match

const hex = (c, a) => {
  const n = parseInt(c.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const short = (n) => (n ?? "?").split("#")[0];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Rows to the chart's model: matches in time, nights, per-player strands, scales. Pure. */
export function model(rows, players, max = 40) {
  const sorted = rows.filter((r) => r && r.at && typeof r.acs === "number").slice().sort((a, b) => a.at.localeCompare(b.at) || String(a.matchId).localeCompare(String(b.matchId)));
  const all = [];
  const byId = new Map();
  for (const r of sorted) {
    let m = byId.get(r.matchId);
    if (!m) byId.set(r.matchId, (m = { id: r.matchId, at: r.at, map: r.map, rows: [] })) && all.push(m);
    m.rows.push(r);
  }
  const matches = all.slice(-max);
  // Nights: a gap of NIGHT_GAP_H hours starts a new one; nights also open a little room in depth.
  let night = -1, prev = null;
  const nights = [];
  matches.forEach((m, i) => {
    const t = Date.parse(m.at);
    if (prev === null || t - prev > NIGHT_GAP_H * 3_600_000) nights.push({ first: i, at: m.at, n: 0 }), night++;
    nights[night].n++;
    m.night = night;
    m.slot = i + night * 1.2;
    prev = t;
  });
  const span = Math.max(1, matches.length ? matches[matches.length - 1].slot - matches[0].slot : 1);
  const ZL = 1; // depth is stretched to the panel's shape by the camera
  const zOf = (slot) => (matches.length < 2 ? ZL : -ZL + ((slot - matches[0].slot) / span) * 2 * ZL);
  matches.forEach((m, i) => (m.z = zOf(m.slot), (m.i = i)));
  nights.forEach((n) => (n.z = matches[n.first].z - (n.first === 0 ? 0.0 : (matches[n.first].z - matches[n.first - 1].z) / 2)));
  // Players, in the app's order; anyone missing gets the next colour.
  const known = new Map(players.map((p, i) => [p.puuid, { ...p, color: p.color ?? PALETTE[i % PALETTE.length] }]));
  const ps = new Map();
  for (const m of matches)
    for (const r of m.rows) {
      if (!ps.has(r.puuid)) {
        const k = known.get(r.puuid) ?? { puuid: r.puuid, name: r.riotName, color: PALETTE[(known.size + ps.size) % PALETTE.length] };
        ps.set(r.puuid, { ...k, name: k.name ?? r.riotName, pts: [] });
      }
      const kd = typeof r.kills === "number" && typeof r.deaths === "number" ? r.kills / Math.max(1, r.deaths) : null;
      ps.get(r.puuid).pts.push({ r, m, acs: r.acs, kd, lkd: kd === null ? null : Math.log2(clamp(kd, 0.12, 8)) });
    }
  const strands = [...ps.values()].sort((a, b) => (players.findIndex((p) => p.puuid === a.puuid) + 1 || 99) - (players.findIndex((p) => p.puuid === b.puuid) + 1 || 99));
  // Form: an exponential running average of ACS and log K/D.
  for (const s of strands) {
    let fa = null, fk = null;
    for (const p of s.pts) {
      fa = fa === null ? p.acs : fa + ALPHA * (p.acs - fa);
      if (p.lkd !== null) fk = fk === null ? p.lkd : fk + ALPHA * (p.lkd - fk);
      p.fa = fa;
      p.fk = fk ?? 0;
      if (p.lkd === null) p.lkd = p.fk;
    }
    const acs = s.pts.map((p) => p.acs);
    const last5 = acs.slice(-5), prev5 = acs.slice(-10, -5);
    const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
    s.form = s.pts.length ? s.pts[s.pts.length - 1].fa : 0;
    s.delta = prev5.length ? mean(last5) - mean(prev5) : last5.length > 1 ? last5[last5.length - 1] - last5[0] : 0;
    s.last = s.pts.slice(-5).map((p) => p.r.result);
  }
  // Scales: ACS to [-1, 1] on round fifties; K/D on a log scale symmetric about 1.0.
  const acsAll = strands.flatMap((s) => s.pts.map((p) => p.acs));
  let lo = Math.floor(Math.min(...acsAll, 150) / 50) * 50, hi = Math.ceil(Math.max(...acsAll, 250) / 50) * 50;
  if (hi - lo < 150) hi = lo + 150;
  const lk = clamp(Math.max(...strands.flatMap((s) => s.pts.map((p) => Math.abs(p.lkd)))) * 1.08, 1.05, 2.2);
  const step = hi - lo > 260 ? 100 : 50;
  const ticks = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi; v += step) ticks.push(v);
  const Y = (acs) => ((acs - lo) / (hi - lo)) * 2 - 1;
  const X = (l) => clamp(l / lk, -1, 1);
  const kdTicks = [0.5, 1, 2].filter((k) => Math.abs(Math.log2(k)) <= lk);
  return { matches, nights, strands, ZL, Y, X, ticks, kdTicks, lo, hi, lk };
}

export function mountStatsChart(el, rows, players = [], opts = {}) {
  const t = { ...T0, ...(opts.t ?? {}) };
  const locale = opts.locale;
  const max = opts.max ?? 40;
  let filter = opts.filter ?? "all";
  let viewName = opts.view ?? "now";
  let M = model(rows, players, max);

  el.classList.add("sc");
  el.innerHTML = `<header class="sc-head"><figcaption class="overline sc-cap"></figcaption><span class="sc-key" aria-hidden="true"><i class="w"></i>${esc(t.win)}<i class="l"></i>${esc(t.loss)}</span><span class="sc-views" role="group">${["now", "run"].map((v) => `<button type="button" data-view="${v}">${esc(v === "now" ? t.viewNow : t.viewRun)}</button>`).join("")}</span></header>
    <div class="sc-body"><div class="sc-stage" tabindex="0" role="group" aria-roledescription="${esc(t.label)}" aria-label="${esc(t.label)}. ${esc(t.keys)}"><canvas aria-hidden="true"></canvas><div class="sc-tip" hidden></div><p class="sc-live" aria-live="polite"></p></div><ol class="sc-rail" aria-label="${esc(t.rail)}"></ol></div>`;
  const cap = el.querySelector(".sc-cap");
  const stage = el.querySelector(".sc-stage");
  const canvas = stage.querySelector("canvas");
  const tip = stage.querySelector(".sc-tip");
  const live = stage.querySelector(".sc-live");
  const rail = el.querySelector(".sc-rail");
  const ctx = canvas.getContext("2d");

  const css = getComputedStyle(el);
  const col = (name, fb) => css.getPropertyValue(name).trim() || fb;
  const C = { ground: col("--ground", "#1e1e2e"), deep: col("--ground-deep", "#11111b"), line: col("--line", "#45475a"), strong: col("--line-strong", "#6c7086"), ink: col("--ink", "#cdd6f4"), muted: col("--ink-muted", "#a6adc8"), accent: col("--accent", "#cba6f7") };

  const mq = matchMedia("(prefers-reduced-motion: reduce)");
  const still = () => mq.matches || document.documentElement.classList.contains("lite");
  let W = 0, H = 0, dpr = 1;
  let yaw = VIEWS[viewName].yaw, pitch = VIEWS[viewName].pitch;
  let lean = { x: 0, y: 0 }, leanTo = { x: 0, y: 0 };
  let onscreen = true, raf = 0, lastT = 0, clock = 0;
  let hover = null, focus = null, hl = null; // {s, i} picks, hl = puuid from the rail
  let drag = null, hits = [];

  // ---------- camera ----------
  function camera() {
    const short = H < 230; // a laptop's one-screen panel: flatter, wider, tighter margins
    const Y0 = yaw + lean.x, P0 = pitch * (short ? 0.45 : 1) + lean.y;
    const cy = Math.cos(Y0), sy = Math.sin(Y0), cp = Math.cos(P0), sp = Math.sin(P0);
    const s2 = sy * sy;
    const narrow = W < 520;
    const padL = narrow ? 34 : 44, padR = narrow ? 58 : 84, padT = short ? 12 : 22, padB = short ? 20 : 26;
    const aw = W - padL - padR, ah = H - padT - padB;
    // The box takes the panel's shape: a wide panel gets a long run of time and a wider K/D floor.
    const aspect = aw / Math.max(1, ah);
    const az = clamp(aspect * 0.78, 1.15, Math.min(3.4, 1 + M.matches.length * 0.12)), ax = clamp(aspect * 0.34, 1, 1.7);
    const rot = (x, y, z) => {
      x *= ax, z *= az;
      const X = x * cy + z * sy, Z1 = -x * sy + z * cy;
      return [X, y * cp - Z1 * sp, y * sp + Z1 * cp];
    };
    let near = -Infinity;
    const corners = [];
    for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) corners.push(rot(x, y, z));
    for (const c of corners) near = Math.max(near, c[2]);
    // The camera stays a set distance off the nearest corner; side-on it backs away, near-orthographic,
    // so ACS heights there stay honest.
    const D = near + 3.6 + 16 * s2 * s2;
    const proj = ([X, Yv, Z]) => {
      const s = (D - near) / (D - Z);
      return [X * s, Yv * s, s, Z];
    };
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const c of corners) {
      const [a, b] = proj(c);
      x0 = Math.min(x0, a), x1 = Math.max(x1, a), y0 = Math.min(y0, b), y1 = Math.max(y1, b);
    }
    // Fill the height; take the width too, stretching across by up to 1.6x rather than leave a hole.
    let ky = ah / (y1 - y0), kx = aw / (x1 - x0);
    if (kx < ky) ky = kx;
    kx = Math.min(kx, ky * (short ? 2.8 : 1.6));
    const ox = padL + (aw - (x1 - x0) * kx) / 2 - x0 * kx;
    const oy = padT + (ah - (y1 - y0) * ky) / 2 + y1 * ky;
    const P = (x, y, z) => {
      const [a, b, s, Z] = proj(rot(x, y, z));
      return { x: ox + a * kx, y: oy - b * ky, s, z: Z };
    };
    return P;
  }

  // ---------- drawing ----------
  const visible = (s) => filter === "all" || s.puuid === filter;
  const weight = (s) => (hl && hl !== s.puuid ? 0.22 : visible(s) ? 1 : 0.14);
  const pick = () => focus ?? hover;

  function draw() {
    if (!W || !H) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const P = camera();
    const zN = M.ZL, zF = -M.ZL;
    const sideOn = Math.sin(yaw) ** 2, headOn = 1 - sideOn;
    ctx.lineCap = "square";
    const line = (a, b, style, w = 1) => {
      ctx.strokeStyle = style;
      ctx.lineWidth = w;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    };
    const text = (s, x, y, font, color, align = "left", base = "middle") => {
      ctx.font = font;
      ctx.fillStyle = color;
      ctx.textAlign = align;
      ctx.textBaseline = base;
      ctx.fillText(s, x, y);
    };
    const mono = '600 10px "Geist Mono", ui-monospace, monospace';

    // The floor: K/D lines running back through time (fade as the box turns side-on).
    if (headOn > 0.05)
      for (const kd of M.kdTicks) {
        const x = M.X(Math.log2(kd));
        const a = P(x, -1, zF), b = P(x, -1, zN);
        line(a, b, hex(kd === 1 ? C.strong : C.line, (kd === 1 ? 0.9 : 0.6) * headOn));
        const lbl = kd === 1 ? `${t.kd} 1.0` : String(kd);
        text(lbl, b.x, b.y + 12, mono, hex(C.muted, headOn), "center");
      }

    // The ACS wall: on the left when head-on, the far side when side-on.
    const wallX = yaw > Math.PI / 4 ? 1 : -1;
    let lastTick = Infinity;
    for (const v of M.ticks) {
      const y = M.Y(v);
      const a = P(wallX, y, zF), b = P(wallX, y, zN);
      line(a, b, hex(C.line, 0.55));
      const end = a.x < b.x ? a : b;
      if (Math.abs(lastTick - end.y) < 13) continue; // short panels: every other number
      text(String(v), end.x - 6, end.y, mono, C.muted, "right");
      lastTick = end.y;
    }
    // Wall edge lines.
    line(P(wallX, -1, zF), P(wallX, -1, zN), hex(C.line, 0.8));

    // Nights: squared gates, the newest one the frame of the present.
    let lastLbl = [];
    M.nights.forEach((n, i) => {
      const recent = M.nights.length < 2 ? 1 : i / (M.nights.length - 1);
      const c = [P(-1, -1, n.z), P(1, -1, n.z), P(1, 1, n.z), P(-1, 1, n.z)];
      ctx.strokeStyle = hex(C.line, 0.28 + 0.5 * recent);
      ctx.lineWidth = 1;
      ctx.beginPath();
      c.forEach((p, j) => (j ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
      const tl = sideOn > 0.5 ? P(-1, -1, n.z) : P(-1, 1, n.z);
      const d = new Date(n.at);
      const lbl = d.toLocaleDateString(locale, { month: "short", day: "numeric" }).toUpperCase();
      const lx = tl.x + 4, ly = sideOn > 0.5 ? tl.y + 12 : tl.y - 8;
      if (lastLbl.every((q) => Math.abs(q.x - lx) > 56 || Math.abs(q.y - ly) > 12)) {
        text(lbl, lx, ly, mono, hex(C.muted, 0.45 + 0.55 * recent));
        lastLbl.push({ x: lx, y: ly });
      }
    });
    // The present: a stronger frame at the nearest edge of the box.
    {
      const c = [P(-1, -1, zN), P(1, -1, zN), P(1, 1, zN), P(-1, 1, zN)];
      ctx.strokeStyle = hex(C.strong, 0.25 + 0.55 * headOn);
      ctx.beginPath();
      c.forEach((p, j) => (j ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.stroke();
    }

    // The picked match: a mauve slice through the box (focus colour), the crew in it ringed.
    const pk = pick();
    const pm = pk ? pk.s.pts[pk.i].m : null;
    if (pm) {
      const c = [P(-1, -1, pm.z), P(1, -1, pm.z), P(1, 1, pm.z), P(-1, 1, pm.z)];
      ctx.fillStyle = hex(C.accent, 0.05);
      ctx.strokeStyle = hex(C.accent, 0.7);
      ctx.beginPath();
      c.forEach((p, j) => (j ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // Data, back to front: strand segments, stalks, beads, and the crew's shared-match links.
    const prims = [];
    const n = M.matches.length;
    for (const s of M.strands) {
      const w = weight(s);
      const pts = s.pts.map((p) => ({ p, f: P(M.X(p.fk), M.Y(p.fa), p.m.z), b: P(M.X(p.lkd), M.Y(p.acs), p.m.z) }));
      s.proj = pts;
      pts.forEach((q, i) => {
        const rec = n < 2 ? 1 : q.p.m.i / (n - 1);
        if (i) prims.push({ z: (q.f.z + pts[i - 1].f.z) / 2, k: "seg", a: pts[i - 1].f, b: q.f, s, w, rec });
        prims.push({ z: q.b.z + 0.001, k: "bead", q, s, w, rec, i });
      });
    }
    for (const m of M.matches) {
      const here = M.strands.filter((s) => s.proj.some((q) => q.p.m === m));
      if (here.length < 2) continue;
      const qs = here.map((s) => s.proj.find((q) => q.p.m === m).b).sort((a, b) => a.y - b.y);
      prims.push({ z: qs[0].z - 0.002, k: "link", qs, on: m === pm, w: Math.min(...here.map(weight)) });
    }
    prims.sort((a, b) => a.z - b.z);
    hits = [];
    for (const d of prims) {
      if (d.k === "seg") {
        const s = d.a.s;
        line(d.a, d.b, hex(d.s.color, (0.25 + 0.75 * d.rec) * d.w), clamp(0.9 + 1.7 * s * (0.4 + 0.6 * d.rec), 0.8, 4.2));
      } else if (d.k === "link") {
        line(d.qs[0], d.qs[d.qs.length - 1], hex(d.on ? C.accent : C.strong, (d.on ? 0.9 : 0.32) * Math.max(d.w, 0.3)), 1);
      } else {
        const { q, s, w, rec } = d;
        const b = q.b, f = q.f;
        const on = pm === q.p.m;
        if (on) line(f, b, hex(s.color, 0.6), 1); // the match against the form it moved
        const size = clamp((2 + 4 * b.s) * (n < 8 ? 1.5 : 1), 3, 11) * (on ? 1.35 : 1);
        const a = (0.4 + 0.6 * rec) * w;
        const x = Math.round(b.x - size / 2) + 0.5, y = Math.round(b.y - size / 2) + 0.5;
        const res = q.p.r.result;
        ctx.lineWidth = 1.25;
        ctx.strokeStyle = hex(s.color, a);
        if (res === "win") {
          ctx.fillStyle = hex(s.color, a);
          ctx.fillRect(x - 0.5, y - 0.5, size + 1, size + 1);
        } else {
          ctx.fillStyle = C.ground;
          ctx.fillRect(x, y, size, size);
          ctx.strokeRect(x, y, size, size);
          if (res === "draw") {
            ctx.fillStyle = hex(s.color, a);
            ctx.beginPath();
            ctx.moveTo(x, y + size);
            ctx.lineTo(x + size, y);
            ctx.lineTo(x + size, y + size);
            ctx.fill();
          }
        }
        if (on) {
          ctx.strokeStyle = hex(C.accent, 0.95);
          ctx.lineWidth = 1.5;
          ctx.strokeRect(x - 3, y - 3, size + 6, size + 6);
        }
        if (w > 0.5) hits.push({ x: b.x, y: b.y, s, i: d.i, z: b.z });
      }
    }

    // Drifters: run along each strand from the past to now, in its colour, additive.
    if (!still()) {
      ctx.globalCompositeOperation = "lighter";
      for (const s of M.strands) {
        const pts = s.proj;
        if (pts.length < 2 || weight(s) < 0.5) continue;
        for (let j = 0; j < 4; j++) {
          const u = (clock * 0.07 + j / 4 + s.puuid.length * 0.13) % 1;
          let prevPt = null;
          for (let k = 0; k <= 7; k++) {
            const v = Math.max(0, u - 0.05 + (k / 7) * 0.05) * (pts.length - 1);
            const i0 = Math.min(pts.length - 2, Math.floor(v)), fr = v - i0;
            const a = pts[i0].f, b = pts[i0 + 1].f;
            const pt = { x: a.x + (b.x - a.x) * fr, y: a.y + (b.y - a.y) * fr };
            if (prevPt) line(prevPt, pt, hex(s.color, (k / 7) * 0.55 * Math.sin(Math.PI * u)), 1.6);
            prevPt = pt;
          }
        }
      }
      ctx.globalCompositeOperation = "source-over";
    }

    // Heads: where each strand is now, named in its colour (the numbers live in the rail).
    const heads = M.strands
      .filter((s) => s.proj.length && weight(s) > 0.5)
      .map((s) => ({ s, h: s.proj[s.proj.length - 1].f }))
      .sort((a, b) => a.h.y - b.h.y);
    const font = '600 12px Geist, sans-serif';
    ctx.font = font;
    const colX = Math.max(...heads.map(({ s, h }) => Math.max(h.x, s.proj[s.proj.length - 1].b.x + 6))) + 16;
    let lastY = -Infinity;
    for (const { s, h } of heads) {
      const size = clamp(6 + 5 * h.s, 8, 13);
      ctx.fillStyle = C.ground;
      ctx.fillRect(h.x - size / 2, h.y - size / 2, size, size);
      ctx.strokeStyle = s.color;
      ctx.lineWidth = 2;
      ctx.strokeRect(h.x - size / 2, h.y - size / 2, size, size);
      ctx.fillStyle = s.color;
      ctx.fillRect(h.x - 1.5, h.y - 1.5, 3, 3);
      const name = short(s.name);
      const tw = ctx.measureText(name).width;
      const ly = Math.max(h.y, lastY + 16);
      lastY = ly;
      const right = colX + tw < W - 2;
      const lx = right ? colX : h.x - size / 2 - 8;
      if (right) line({ x: h.x + size / 2 + 2, y: h.y }, { x: lx - 4, y: ly }, hex(s.color, 0.45), 1);
      text(name, lx, ly, font, s.color, right ? "left" : "right");
    }
  }

  // ---------- the loop: only while it moves, on screen, in a visible tab ----------
  function settle(dt) {
    const target = VIEWS[viewName];
    if (still() || drag) {
      if (!drag) (yaw = target.yaw), (pitch = target.pitch);
      lean = { x: 0, y: 0 };
      return false;
    }
    const e = 1 - Math.exp(-dt * 7);
    yaw += (target.yaw - yaw) * e;
    pitch += (target.pitch - pitch) * e;
    lean.x += (leanTo.x - lean.x) * e;
    lean.y += (leanTo.y - lean.y) * e;
    return Math.abs(target.yaw - yaw) > 1e-3 || Math.abs(lean.x - leanTo.x) > 1e-3;
  }
  function frame(now) {
    raf = 0;
    if (!onscreen || document.hidden) return;
    const dt = lastT ? Math.min(0.1, (now - lastT) / 1000) : 0.016;
    if (!still() && now - lastT < 30) return void (raf = requestAnimationFrame(frame)); // ~30 fps
    lastT = now;
    clock += dt;
    const moving = settle(dt);
    draw();
    if (moving || !still()) raf = requestAnimationFrame(frame);
  }
  const kick = () => {
    if (!raf && onscreen && !document.hidden) raf = requestAnimationFrame(frame);
  };

  // ---------- the rail: the crew by form ----------
  function renderRail() {
    const list = M.strands.filter((s) => s.pts.length).slice().sort((a, b) => b.form - a.form);
    rail.innerHTML = list
      .map((s, i) => {
        const d = Math.round(s.delta);
        const sq = s.last.map((r) => `<i class="${r === "win" ? "w" : r === "draw" ? "d" : "l"}" style="--c:${s.color}"></i>`).join("");
        return `<li data-p="${esc(s.puuid)}" class="${visible(s) ? "" : "off"}" style="--c:${s.color}"><span class="sc-rank">${i + 1}</span><span class="sc-who"><i></i>${esc(short(s.name))}</span><b class="sc-form">${Math.round(s.form)}</b><span class="sc-delta" title="last 5 vs the 5 before">${d > 0 ? "+" : d < 0 ? "−" : "±"}${Math.abs(d)}</span><span class="sc-last" aria-label="last ${s.last.length}: ${s.last.join(", ")}">${sq}</span></li>`;
      })
      .join("");
  }

  // ---------- picking: hover, keyboard focus, the tip ----------
  const fmtDate = (iso) => {
    const d = new Date(iso);
    return `${d.toLocaleDateString(locale, { month: "short", day: "numeric" })} · ${d.toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" })}`;
  };
  const resWord = (r) => (r === "win" ? t.win : r === "draw" ? t.draw : t.loss);
  function describe(pk) {
    const p = pk.s.pts[pk.i], r = p.r;
    const kda = [r.kills, r.deaths, r.assists].map((x) => x ?? "–").join("/");
    return `${short(pk.s.name)}, ${r.map}, ${r.agent}, ${resWord(r.result)}, ${t.acs} ${r.acs}, ${kda}${typeof r.hs === "number" ? `, ${t.hs} ${r.hs}%` : ""}, ${fmtDate(r.at)}`;
  }
  function showTip(pk) {
    if (!pk) return void (tip.hidden = true);
    const p = pk.s.pts[pk.i], m = p.m;
    const crew = M.strands.flatMap((s) => s.pts.filter((q) => q.m === m).map((q) => ({ s, r: q.r }))).sort((a, b) => (a.s === pk.s ? -1 : b.s === pk.s ? 1 : b.r.acs - a.r.acs));
    tip.innerHTML = `<div class="sc-tip-head"><b>${esc(m.map ?? "")}</b><span>${esc(fmtDate(m.at))}</span></div>${crew
      .map(({ s, r }) => `<div class="sc-tip-row"><i class="${r.result === "win" ? "w" : r.result === "draw" ? "d" : "l"}" style="--c:${s.color}"></i><span class="n">${esc(short(s.name))}</span><span class="a">${esc(r.agent ?? "")}</span><b>${r.acs}</b><span>${[r.kills, r.deaths, r.assists].map((x) => x ?? "–").join("/")}</span><span>${typeof r.hs === "number" ? `${r.hs}%` : "–"}</span></div>`)
      .join("")}<div class="sc-tip-foot">${esc(resWord(p.r.result))} · ${p.r.rounds ?? "?"} rounds · ${t.acs} · K/D/A · ${t.hs}</div>`;
    tip.hidden = false;
    const q = pk.s.proj?.[pk.i]?.b;
    if (!q) return;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let x = q.x + 16, y = q.y - th / 2;
    if (x + tw > W - 6) x = q.x - 16 - tw;
    x = clamp(x, 6, Math.max(6, W - tw - 6));
    y = clamp(y, 6, Math.max(6, H - th - 6));
    tip.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
  function setPick(kind, pk) {
    if (kind === "hover") hover = pk;
    else focus = pk;
    draw();
    showTip(pick());
    if (kind === "focus" && pk) live.textContent = describe(pk);
  }
  function nearest(x, y) {
    let best = null, bd = 18 * 18;
    for (const h of hits) {
      const d = (h.x - x) ** 2 + (h.y - y) ** 2 - h.z * 4; // nearer beads win ties
      if (d < bd) (bd = d), (best = h);
    }
    return best ? { s: best.s, i: best.i } : null;
  }

  // ---------- events ----------
  const ro = new ResizeObserver(() => {
    const r = stage.getBoundingClientRect();
    dpr = Math.min(2, devicePixelRatio || 1);
    W = Math.max(1, Math.round(r.width));
    H = Math.max(1, Math.round(r.height));
    el.classList.toggle("sc-tight", H < 300 && W > 400);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    draw();
    showTip(pick());
    kick();
  });
  ro.observe(stage);
  const io = new IntersectionObserver(([e]) => {
    onscreen = e.isIntersecting;
    if (onscreen) kick();
  });
  io.observe(stage);
  const onVis = () => {
    lastT = 0;
    kick();
  };
  document.addEventListener("visibilitychange", onVis);
  const onMode = () => {
    draw();
    kick();
  };
  mq.addEventListener("change", onMode);
  const mo = new MutationObserver(onMode);
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

  const local = (e) => {
    const r = stage.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const onDown = (e) => {
    if (e.button !== 0) return;
    drag = { x0: e.clientX, yaw0: yaw, moved: false, id: e.pointerId };
  };
  const onMove = (e) => {
    const { x, y } = local(e);
    if (drag) {
      const dx = e.clientX - drag.x0;
      if (!drag.moved && Math.abs(dx) > 5) (drag.moved = true), stage.setPointerCapture(drag.id), stage.classList.add("turning"), setPick("hover", null);
      if (drag.moved) {
        yaw = clamp(drag.yaw0 + dx * 0.006, -0.25, Math.PI / 2 + 0.2);
        draw();
        return;
      }
    }
    if (e.pointerType === "mouse" && !still()) leanTo = { x: (x / W - 0.5) * 0.1, y: (y / H - 0.5) * 0.06 };
    const pk = nearest(x, y);
    if ((pk?.s !== hover?.s || pk?.i !== hover?.i)) setPick("hover", pk);
    kick();
  };
  const onUp = () => {
    if (drag?.moved) {
      stage.classList.remove("turning");
      // Snap to the nearer view; its button takes the press.
      setView(Math.abs(yaw - VIEWS.run.yaw) < Math.abs(yaw - VIEWS.now.yaw) ? "run" : "now");
    }
    drag = null;
  };
  const onLeave = () => {
    leanTo = { x: 0, y: 0 };
    if (!drag) setPick("hover", null);
    kick();
  };
  stage.addEventListener("pointerdown", onDown);
  stage.addEventListener("pointermove", onMove);
  stage.addEventListener("pointerup", onUp);
  stage.addEventListener("pointercancel", onUp);
  stage.addEventListener("pointerleave", onLeave);

  const order = () => M.strands.filter((s) => s.pts.length && visible(s)).sort((a, b) => b.form - a.form);
  const onKey = (e) => {
    const list = order();
    if (!list.length) return;
    let pk = focus;
    if (e.key === "Escape") return void (focus && (e.preventDefault(), setPick("focus", null)));
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    if (!pk || !list.includes(pk.s)) pk = { s: list[0], i: list[0].pts.length - 1 };
    else if (e.key === "ArrowLeft") pk = { s: pk.s, i: Math.max(0, pk.i - 1) };
    else if (e.key === "ArrowRight") pk = { s: pk.s, i: Math.min(pk.s.pts.length - 1, pk.i + 1) };
    else if (e.key === "Home") pk = { s: pk.s, i: 0 };
    else if (e.key === "End") pk = { s: pk.s, i: pk.s.pts.length - 1 };
    else {
      // Another player, at the same match if they played it, else the nearest in time.
      const j = (list.indexOf(pk.s) + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length;
      const s = list[j], m = pk.s.pts[pk.i].m;
      let i = s.pts.findIndex((q) => q.m === m);
      if (i < 0) i = s.pts.reduce((bi, q, k) => (Math.abs(q.m.i - m.i) < Math.abs(s.pts[bi].m.i - m.i) ? k : bi), 0);
      pk = { s, i };
    }
    setPick("focus", pk);
  };
  stage.addEventListener("keydown", onKey);
  const onBlur = () => focus && setPick("focus", null);
  stage.addEventListener("blur", onBlur);

  const views = el.querySelector(".sc-views");
  function setView(v) {
    viewName = v;
    cap.textContent = v === "now" ? t.now : t.run;
    views.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === v)));
    el.dataset.view = v;
    if (still()) settle(0), draw();
    lastT = 0;
    kick();
  }
  views.addEventListener("click", (e) => {
    const b = e.target.closest("[data-view]");
    if (b) setView(b.dataset.view);
  });
  rail.addEventListener("pointerover", (e) => {
    const li = e.target.closest("[data-p]");
    hl = li ? li.dataset.p : null;
    draw();
  });
  rail.addEventListener("pointerleave", () => ((hl = null), draw()));
  rail.addEventListener("click", (e) => {
    const li = e.target.closest("[data-p]");
    if (li && opts.onPick) opts.onPick(li.dataset.p);
  });

  setView(viewName);
  renderRail();
  if (document.fonts?.ready) document.fonts.ready.then(() => draw());

  return {
    update(nextRows = rows, nextFilter = filter) {
      rows = nextRows;
      filter = nextFilter;
      M = model(rows, players, max);
      hover = focus = null;
      tip.hidden = true;
      renderRail();
      draw();
      kick();
    },
    view: setView,
    destroy() {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      mo.disconnect();
      mq.removeEventListener("change", onMode);
      document.removeEventListener("visibilitychange", onVis);
      el.classList.remove("sc");
      el.innerHTML = "";
    },
  };
}
