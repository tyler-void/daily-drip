// The thing in the walls: a live fluid behind the board whose lines show only in the gaps between panels,
// like something rogue pressing at the cracks, waiting to leak out. Runs here, off the page's main thread,
// on a canvas the page hands over (OffscreenCanvas).
//
// The physics is Rayleigh–Bénard convection, the textbook problem (a floor held hot under cold fluid; the hot
// layer erupts in plumes), as popularised on the web by Alistair Roberts's "Blackbody" page. This is an
// independent implementation of the standard method:
// - 2D Boussinesq equations in free-fall units: vorticity w and temperature T, with
//   Dw/Dt = sqrt(Pr/Ra) ∇²w + ∂T/∂x and DT/Dt = ∇²T / sqrt(Ra·Pr) − c(y)·T; streamfunction ∇²ψ = −w.
// - Periodic in x; free-slip walls (w = ψ = 0); the floor at T = 1, the lid at T = 0. The fluid also cools
//   with height, c(y), so plumes fade as they rise and it never settles into still cells.
// - Semi-Lagrangian advection (a midpoint backtrace), explicit diffusion, and a Poisson solve by FFT across
//   and a tridiagonal (Thomas) sweep down each wavenumber.
// - Drawn as isotherms (lines of equal temperature) by marching squares, additive, in the design's cool
//   colours: the coldest lines barely there, the hottest in spark teal.
// The pointer warms the floor under it: the thing in the walls leans toward whoever is looking.

const PR = 0.7;
const RA = 5e6; // turbulent enough to look restless, still resolved on the coarse grid
const COOL = 1.6; // how hard the fluid cools with height (0 = classic closed cells)
const SPEED = 0.7; // simulated time per second
const FPS = 30;
const LEVELS = 9;

let canvas = null, ctx = null, sim = null, running = false, timer = 0, dpr = 1, W = 0, H = 0;
let heatX = -1, heatAmp = 0;
// Places it keeps away from (CSS px rects from the page, such as the agent card): its lines fade out over a
// soft margin around each, and drifters there are sent elsewhere.
let avoid = [];
const AVOID_MARGIN = 84;
// From the design's tokens: ink-muted lavender for the cold lines, through accent, to spark teal.
const STOPS = [[0, [108, 112, 134]], [0.45, [180, 190, 254]], [0.75, [203, 166, 247]], [1, [148, 226, 213]]];

function colour(t, alpha) {
  let i = 1;
  while (i < STOPS.length - 1 && t > STOPS[i][0]) i++;
  const [t0, a] = STOPS[i - 1], [t1, b] = STOPS[i], k = Math.max(0, Math.min(1, (t - t0) / (t1 - t0 || 1)));
  return `rgba(${a.map((v, j) => Math.round(v + (b[j] - v) * k)).join(",")},${alpha})`;
}

function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** An in-place radix-2 complex FFT of length n (a power of two); sign -1 forward, +1 inverse (unscaled). */
function makeFFT(n) {
  const bits = Math.log2(n), rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
    rev[i] = r;
  }
  for (let i = 0; i < n / 2; i++) cos[i] = Math.cos((2 * Math.PI * i) / n), sin[i] = Math.sin((2 * Math.PI * i) / n);
  return (re, im, sign) => {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        let t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let start = 0; start < n; start += size)
        for (let k = 0; k < half; k++) {
          const c = cos[k * step], s = sign * sin[k * step], a = start + k, b = a + half;
          const tr = re[b] * c - im[b] * s, ti = re[b] * s + im[b] * c;
          re[b] = re[a] - tr; im[b] = im[a] - ti;
          re[a] += tr; im[a] += ti;
        }
    }
  };
}

function makeSim(nx, ny, Lx, seed) {
  const n = nx * ny, dx = Lx / nx, dy = 1 / ny, idx2 = 1 / (dx * dx), idy2 = 1 / (dy * dy);
  const nu = Math.sqrt(PR / RA), kappa = 1 / Math.sqrt(RA * PR);
  const T = new Float32Array(n), w = new Float32Array(n), psi = new Float32Array(n);
  const u = new Float32Array(n), v = new Float32Array(n), T2 = new Float32Array(n), w2 = new Float32Array(n);
  const floor = new Float32Array(nx).fill(1), cool = new Float32Array(ny);
  const fft = makeFFT(nx), rand = rng(seed);
  const hatRe = new Float64Array(n), hatIm = new Float64Array(n), rowRe = new Float64Array(nx), rowIm = new Float64Array(nx);
  const kx2 = Float64Array.from({ length: nx }, (_, k) => (2 - 2 * Math.cos((2 * Math.PI * k) / nx)) * idx2);
  const cp = new Float64Array(ny);
  const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  for (let j = 0; j < ny; j++) cool[j] = COOL * smooth(0.14, 0.8, (j + 0.5) * dy);
  // A thin hot layer on the floor, wrinkled along x so the plumes don't all rise at once.
  const modes = Array.from({ length: 16 }, () => [1 + Math.floor(rand() * 14), rand() * 2 * Math.PI, rand() - 0.5]);
  for (let i = 0; i < nx; i++) {
    let wobble = 0;
    for (const [m, ph, a] of modes) wobble += a * Math.cos((2 * Math.PI * m * i) / nx + ph);
    const delta = 0.035 * (1 + 0.15 * wobble);
    for (let j = 0; j < ny; j++) T[j * nx + i] = Math.exp(-((((j + 0.5) * dy) / delta) ** 2));
  }
  let maxSpeed = 1e-6, time = 0;
  // A message being written into the fluid: the letters (0..1), the area it owns (0..1, soft-edged), and
  // how strongly the fluid is held to them.
  let mask = null, area = null, hold = 0;

  function poisson() {
    // ∇²ψ = −w: FFT each row across x, solve each wavenumber's tridiagonal system down y, transform back.
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) rowRe[i] = -w[j * nx + i], rowIm[i] = 0;
      fft(rowRe, rowIm, -1);
      for (let k = 0; k < nx; k++) hatRe[j * nx + k] = rowRe[k], hatIm[j * nx + k] = rowIm[k];
    }
    for (let k = 0; k < nx; k++) {
      // (ψ[j+1] − 2ψ[j] + ψ[j−1])/dy² − kx²ψ[j] = rhs; ψ = 0 on the wall faces (ghost = −ψ).
      const base = -2 * idy2 - kx2[k];
      for (let j = 0; j < ny; j++) {
        const diag = base - (j === 0 || j === ny - 1 ? idy2 : 0);
        const denom = diag - (j > 0 ? idy2 * cp[j - 1] : 0);
        cp[j] = idy2 / denom;
        const o = j * nx + k, p = (j - 1) * nx + k;
        hatRe[o] = (hatRe[o] - (j > 0 ? idy2 * hatRe[p] : 0)) / denom;
        hatIm[o] = (hatIm[o] - (j > 0 ? idy2 * hatIm[p] : 0)) / denom;
      }
      for (let j = ny - 2; j >= 0; j--) {
        const o = j * nx + k, q = (j + 1) * nx + k;
        hatRe[o] -= cp[j] * hatRe[q];
        hatIm[o] -= cp[j] * hatIm[q];
      }
    }
    for (let j = 0; j < ny; j++) {
      for (let k = 0; k < nx; k++) rowRe[k] = hatRe[j * nx + k], rowIm[k] = hatIm[j * nx + k];
      fft(rowRe, rowIm, 1);
      for (let i = 0; i < nx; i++) psi[j * nx + i] = rowRe[i] / nx;
    }
  }

  function velocity() {
    let fastest = 1e-6;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const o = j * nx + i, p = psi[o];
        const up = j < ny - 1 ? psi[o + nx] : -p, down = j > 0 ? psi[o - nx] : -p;
        const uu = (up - down) / (2 * dy), vv = -(psi[j * nx + ((i + 1) % nx)] - psi[j * nx + ((i - 1 + nx) % nx)]) / (2 * dx);
        u[o] = uu; v[o] = vv;
        const s = Math.abs(uu) / dx + Math.abs(vv) / dy;
        if (s > fastest) fastest = s;
      }
    maxSpeed = fastest;
  }

  /** Bilinear sample of field f at grid coordinates (x, y): periodic in x, clamped in y. */
  function sample(f, x, y) {
    y = Math.max(0, Math.min(ny - 1, y));
    const x0 = Math.floor(x), y0 = Math.min(ny - 2, Math.floor(y)), tx = x - x0, ty = y - y0;
    const a = ((x0 % nx) + nx) % nx, b = (a + 1) % nx, r0 = y0 * nx, r1 = r0 + nx;
    return (f[r0 + a] * (1 - tx) + f[r0 + b] * tx) * (1 - ty) + (f[r1 + a] * (1 - tx) + f[r1 + b] * tx) * ty;
  }

  function advect(dt) {
    const sx = dt / dx, sy = dt / dy;
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const o = j * nx + i;
        // Midpoint backtrace: half a step back, read the velocity there, then the full step back with it.
        const mx = i - 0.5 * sx * u[o], my = j - 0.5 * sy * v[o];
        const x = i - sx * sample(u, mx, my), y = j - sy * sample(v, mx, my);
        T2[o] = sample(T, x, y);
        w2[o] = sample(w, x, y);
      }
  }

  function forces(dt) {
    for (let j = 0; j < ny; j++) {
      const c = cool[j];
      for (let i = 0; i < nx; i++) {
        const o = j * nx + i, r = j * nx + ((i + 1) % nx), l = j * nx + ((i - 1 + nx) % nx);
        const t = T2[o], tUp = j < ny - 1 ? T2[o + nx] : -t, tDown = j > 0 ? T2[o - nx] : 2 * floor[i] - t;
        T[o] = t + dt * (kappa * ((T2[r] + T2[l] - 2 * t) * idx2 + (tUp + tDown - 2 * t) * idy2) - c * t);
        const q = w2[o], qUp = j < ny - 1 ? w2[o + nx] : -q, qDown = j > 0 ? w2[o - nx] : -q;
        w[o] = q + dt * (nu * ((w2[r] + w2[l] - 2 * q) * idx2 + (qUp + qDown - 2 * q) * idy2) + (T2[r] - T2[l]) / (2 * dx));
      }
    }
    // A message: inside the letters the fluid is pulled hot and its swirl damped, so the isotherms trace
    // their outlines; let go, and the plumes tear them apart.
    // Inside its area the fluid is pulled hot in the letters and cold around them, so nothing else crosses it.
    if (mask && hold > 0) {
      const k = Math.min(1, dt * 12 * hold);
      for (let o = 0; o < n; o++) {
        const a = area[o];
        if (a > 0) {
          T[o] += k * a * (1.3 * mask[o] - T[o]);
          w[o] *= 1 - k * a;
        }
      }
    }
    // A little noise in the hot layer keeps new plumes coming.
    const amp = 0.03 * Math.sqrt(dt);
    for (let o = 0; o < 2 * nx; o++) T[o] += amp * (rand() - 0.5);
  }

  return {
    nx, ny, T, u, v, dx, dy, floor, sample,
    advance(span) {
      let done = 0;
      while (done < span - 1e-9) {
        velocity();
        const dt = Math.min(0.02, 1.2 / maxSpeed, (0.2 * Math.min(dx, dy) ** 2) / Math.max(nu, kappa), span - done);
        advect(dt);
        forces(dt);
        poisson();
        done += dt;
        time += dt;
      }
    },
    /** Write a message: `m` is a 0..1 mask on the grid (or null), `h` how hard to hold the fluid to it. */
    say(m, h) {
      if (m) (mask = m.letters), (area = m.area);
      hold = h;
    },
    /** A lunge: a swirl of the given strength at (x, y) in 0..1, pulling hot fluid into it. */
    kick(x, y, strength) {
      const r = 0.12, cx = x * Lx;
      for (let j = 0; j < ny; j++) {
        const dyy = (j + 0.5) * dy - y;
        for (let i = 0; i < nx; i++) {
          let dxx = Math.abs(i * dx - cx);
          if (dxx > Lx / 2) dxx = Lx - dxx;
          const q = (dxx * dxx + dyy * dyy) / (r * r);
          if (q > 9) continue;
          const o = j * nx + i, g = Math.exp(-q);
          w[o] += strength * g;
          T[o] += (0.95 - T[o]) * g * 0.6;
        }
      }
      poisson();
    },
    /** Warm the floor around x (0..1); amp 0 lets it cool back to 1. */
    heat(x, amp) {
      const width = 0.05;
      for (let i = 0; i < nx; i++) {
        let d = Math.abs(i / nx - x);
        if (d > 0.5) d = 1 - d;
        floor[i] = 1 + (x < 0 ? 0 : amp * Math.exp(-((d / width) ** 2)));
      }
    },
  };
}

// Marching squares: corners are bits (1 top-left, 2 top-right, 4 bottom-right, 8 bottom-left; set = above
// the level); each case lists the cell edges (0 top, 1 right, 2 bottom, 3 left) a line joins. The two
// saddles (5, 10) are split by the cell's mean.
const CASES = [[], [3, 0], [0, 1], [3, 1], [1, 2], null, [0, 2], [2, 3], [2, 3], [0, 2], null, [1, 2], [3, 1], [0, 1], [3, 0], []];

// ---------- its forms ----------
// One fluid, several ways of showing itself, after the Blackbody gallery's techniques (and kinda-frame's
// ports of them): isotherms (contours of temperature), drifters (particles carried by the current, leaving
// fading trails), streamlines (the current's paths traced as strands) and ridgelines (stacked horizons
// lifted by the heat, nearer ones hiding those behind, drawn back to front). It changes form every minute
// or so, fading out and back in as something else.
const FORMS = ["iso", "drift", "stream", "ridge"];
let form = "iso", fade = 0, fading = 1, formClock = 0, formFor = 55;
let trail = null, tctx = null, parts = null, seeds = null;

function draw() {
  if (!sim) return;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.globalCompositeOperation = "source-over";
  ctx.clearRect(0, 0, W, H);
  ctx.lineWidth = Math.max(1, dpr);
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.globalAlpha = fade;
  if (form === "iso") drawIso();
  else if (form === "drift") drawDrift();
  else if (form === "stream") drawStream();
  else drawRidge();
  ctx.globalAlpha = 1;
  keepAway();
  // A message reads in every form: its own rectangle cleared and its letters drawn as isotherms.
  if (saying && form !== "iso") {
    const [x, y, w, h] = saying.px, a = Math.min(1, saying.t / 1.4, Math.max(0, 7.5 - saying.t));
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    ctx.globalCompositeOperation = "destination-out";
    ctx.globalAlpha = a;
    ctx.fillRect(x, y, w, h);
    drawIso();
    ctx.restore();
  }
}

/** Erase its lines around the places it keeps away from, fading in over the margin (eight nested rects). */
function keepAway() {
  if (!avoid.length) return;
  ctx.globalCompositeOperation = "destination-out";
  ctx.fillStyle = "#000";
  ctx.globalAlpha = 0.3;
  for (const r of avoid)
    for (let k = 0; k < 8; k++) {
      const m = AVOID_MARGIN * dpr * (1 - k / 8);
      ctx.fillRect(r.x * dpr - m, r.y * dpr - m, r.w * dpr + 2 * m, r.h * dpr + 2 * m);
    }
  ctx.globalAlpha = 1;
}
/** Whether a canvas point (device px) is inside a place it keeps away from, margin included. */
const shunned = (x, y) => avoid.some((r) => x > (r.x - AVOID_MARGIN) * dpr && x < (r.x + r.w + AVOID_MARGIN) * dpr && y > (r.y - AVOID_MARGIN) * dpr && y < (r.y + r.h + AVOID_MARGIN) * dpr);

/** The colour of a temperature (0 cold to 1 hot), with an alpha; cached in buckets. */
const BUCKETS = 6;
const tone = (t, alpha) => colour(Math.max(0, Math.min(1, t)), alpha.toFixed(2));

/** Drifters: particles carried by the fluid's own velocity, drawn into a trail layer that fades each frame. */
function drawDrift() {
  const { nx, ny, u, v, T, dx, dy, sample } = sim;
  if (!trail || trail.width !== W || trail.height !== H) {
    trail = new OffscreenCanvas(W, H);
    tctx = trail.getContext("2d");
    parts = null;
  }
  const spawn = () => ({ x: Math.random() * nx, y: Math.random() * (ny - 1), life: 2 + Math.random() * 7 });
  if (!parts) parts = Array.from({ length: Math.round((W * H) / (dpr * dpr) / 1100) }, spawn);
  tctx.globalCompositeOperation = "destination-out";
  tctx.fillStyle = "rgba(0,0,0,0.07)";
  tctx.fillRect(0, 0, W, H);
  tctx.globalCompositeOperation = "lighter";
  tctx.lineWidth = Math.max(1, dpr);
  tctx.lineCap = "round";
  const cw = W / nx, ch = H / ny, step = (SPEED / FPS) * 1.6;
  const paths = Array.from({ length: BUCKETS }, () => new Path2D());
  for (let k = 0; k < parts.length; k++) {
    const p = parts[k];
    const x1 = p.x + (sample(u, p.x, p.y) / dx) * step, y1 = p.y + (sample(v, p.x, p.y) / dy) * step;
    p.life -= 1 / FPS;
    if (p.life <= 0 || y1 < 0 || y1 > ny - 1 || Math.abs(x1 - p.x) > nx / 2 || shunned(x1 * cw, H - (y1 + 0.5) * ch)) {
      parts[k] = spawn();
      continue;
    }
    const b = Math.min(BUCKETS - 1, Math.floor(sample(T, p.x, p.y) * BUCKETS));
    paths[b].moveTo(p.x * cw, H - (p.y + 0.5) * ch);
    paths[b].lineTo((((x1 % nx) + nx) % nx) * cw, H - (y1 + 0.5) * ch);
    p.x = ((x1 % nx) + nx) % nx;
    p.y = y1;
  }
  paths.forEach((path, b) => {
    tctx.strokeStyle = tone(b / (BUCKETS - 1), 0.35 + 0.5 * (b / (BUCKETS - 1)));
    tctx.stroke(path);
  });
  ctx.globalCompositeOperation = "lighter";
  ctx.drawImage(trail, 0, 0);
}

/** Streamlines: from seeds on a jittered grid, the current's path traced a short way both ways. */
function drawStream() {
  const { nx, ny, u, v, T, dx, dy, sample } = sim;
  const gap = 34 * dpr;
  if (!seeds || seeds.W !== W || seeds.H !== H) {
    seeds = [];
    seeds.W = W;
    seeds.H = H;
    for (let y = gap / 2; y < H; y += gap) for (let x = gap / 2; x < W; x += gap) seeds.push([(x + (Math.random() - 0.5) * gap) / (W / nx), (H - y + (Math.random() - 0.5) * gap) / (H / ny) - 0.5]);
  }
  const cw = W / nx, ch = H / ny;
  const paths = Array.from({ length: BUCKETS }, () => new Path2D());
  ctx.globalCompositeOperation = "lighter";
  for (const [sx, sy] of seeds) {
    if (sy < 0 || sy > ny - 1) continue;
    const speed = Math.hypot(sample(u, sx, sy) / dx, sample(v, sx, sy) / dy);
    if (speed < 2) continue; // still water draws nothing
    const b = Math.min(BUCKETS - 1, Math.floor(sample(T, sx, sy) * BUCKETS));
    const path = paths[b];
    for (const dir of [1, -1]) {
      let x = sx, y = sy;
      path.moveTo(x * cw, H - (y + 0.5) * ch);
      for (let k = 0; k < 16; k++) {
        const a = sample(u, x, y) / dx, c = sample(v, x, y) / dy, m = Math.hypot(a, c) || 1;
        x += (dir * 0.7 * a) / m;
        y += (dir * 0.7 * c) / m;
        if (y < 0 || y > ny - 1 || x < 0 || x > nx - 1) break;
        path.lineTo(x * cw, H - (y + 0.5) * ch);
      }
    }
  }
  paths.forEach((path, b) => {
    ctx.strokeStyle = tone(b / (BUCKETS - 1), 0.22 + 0.55 * (b / (BUCKETS - 1)));
    ctx.stroke(path);
  });
}

/** Ridgelines: horizons stacked down the screen, each lifted by the temperature at its height; drawn back
 *  (top) to front (bottom), each first erasing what lies under it, then stroking itself. */
function drawRidge() {
  const { nx, ny, T, sample } = sim;
  const gap = 15 * dpr, amp = gap * 5.5, stepX = 4 * dpr;
  ctx.globalCompositeOperation = "source-over";
  let r = 0;
  for (let base = gap * 2; base < H + amp * 0.3; base += gap, r++) {
    const j = Math.max(0, Math.min(ny - 1, (H - base) / (H / ny) - 0.5));
    const pts = [];
    for (let x = 0; x <= W + stepX; x += stepX) {
      const i = (x / W) * nx;
      // A little of the rows below too, so ridges swell ahead of the heat beneath them.
      const t = 0.6 * sample(T, i, j) + 0.4 * sample(T, i, Math.max(0, j - 3));
      pts.push([x, base - amp * t * t]);
    }
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    ctx.lineTo(W, H);
    ctx.lineTo(0, H);
    ctx.closePath();
    ctx.globalCompositeOperation = "destination-out";
    ctx.fill();
    ctx.globalCompositeOperation = "lighter";
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (const [x, y] of pts) ctx.lineTo(x, y);
    const near = base / H;
    ctx.strokeStyle = tone(0.15 + 0.85 * sample(T, nx / 2, j), 0.16 + 0.45 * near);
    ctx.stroke();
  }
}

function drawIso() {
  const { nx, ny, T } = sim;
  ctx.globalCompositeOperation = "lighter";
  // Grid point (i, j) sits at x = i·cw, and y measured up from the canvas's bottom.
  const cw = W / nx, ch = H / ny;
  const X = (i) => i * cw, Y = (j) => H - (j + 0.5) * ch;
  for (let L = 0; L < LEVELS; L++) {
    const level = 0.05 + (0.85 * L) / (LEVELS - 1);
    ctx.beginPath();
    for (let j = 0; j < ny - 1; j++)
      for (let i = 0; i < nx; i++) {
        const i1 = (i + 1) % nx;
        // Corners: a bottom-left (j, i), b bottom-right, c top-right, d top-left (up is j + 1).
        const a = T[j * nx + i], b = T[j * nx + i1], c = T[(j + 1) * nx + i1], d = T[(j + 1) * nx + i];
        const code = (d > level ? 1 : 0) | (c > level ? 2 : 0) | (b > level ? 4 : 0) | (a > level ? 8 : 0);
        if (code === 0 || code === 15) continue;
        const edge = (e) => {
          // Where the level crosses edge e, by linear interpolation along it.
          if (e === 0) { const t = (level - d) / (c - d); return [X(i + t), Y(j + 1)]; }
          if (e === 1) { const t = (level - b) / (c - b); return [X(i + 1), Y(j + t)]; }
          if (e === 2) { const t = (level - a) / (b - a); return [X(i + t), Y(j)]; }
          const t = (level - a) / (d - a); return [X(i), Y(j + t)];
        };
        let pairs = CASES[code];
        if (!pairs) {
          const high = (a + b + c + d) / 4 > level;
          // 5: top-left and bottom-right above. Mean above: they join, and the lines cut off the other two
          // corners; below: the lines ring the two that are above. 10 is the mirror.
          pairs = code === 5 ? (high ? [2, 3, 0, 1] : [3, 0, 1, 2]) : high ? [3, 0, 1, 2] : [0, 1, 2, 3];
        }
        for (let p = 0; p < pairs.length; p += 2) {
          const [x0, y0] = edge(pairs[p]), [x1, y1] = edge(pairs[p + 1]);
          ctx.moveTo(x0, y0);
          ctx.lineTo(x1, y1);
        }
      }
    const t = L / (LEVELS - 1);
    ctx.strokeStyle = colour(t, (0.24 + 0.6 * t).toFixed(2));
    ctx.stroke();
  }
}

// ---------- what it says ----------
// The page picks the words and an empty rectangle between the panels (CSS px); here the words are drawn
// into a mask on the simulation's grid, faded in over a second, held, then let go.
let saying = null; // { t: seconds since it began }
function sayMask(text, rect) {
  const { nx, ny } = sim;
  const cssW = W / dpr, cssH = H / dpr;
  const gx = (rect.x / cssW) * nx, gw = (rect.w / cssW) * nx, gh = (rect.h / cssH) * ny;
  const gyTop = (rect.y / cssH) * ny; // from the top of the canvas
  const off = new OffscreenCanvas(nx, ny), c = off.getContext("2d");
  // The largest size the text fits the rectangle at, in grid cells; at least 6 cells tall to be legible.
  let size = Math.min(gh * 0.8, 40);
  c.font = `800 ${size}px monospace`;
  const width = c.measureText(text).width;
  if (width > gw * 0.92) size *= (gw * 0.92) / width;
  if (size < 6) return null;
  c.font = `800 ${size}px monospace`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillStyle = "#fff";
  c.fillText(text, gx + gw / 2, gyTop + gh / 2);
  const px = c.getImageData(0, 0, nx, ny).data, letters = new Float32Array(nx * ny), area = new Float32Array(nx * ny);
  // The area: the rectangle, its edge softened over 3 cells. The canvas's rows run top-down; the
  // simulation's j runs up from the floor.
  const soft = (d) => Math.max(0, Math.min(1, d / 3));
  for (let row = 0; row < ny; row++)
    for (let i = 0; i < nx; i++) {
      const o = (ny - 1 - row) * nx + i;
      letters[o] = px[(row * nx + i) * 4 + 3] / 255;
      area[o] = soft(Math.min(i - gx, gx + gw - i, row - gyTop, gyTop + gh - row));
    }
  return { letters, area };
}

function tick() {
  if (!running) return;
  if (saying) {
    saying.t += 1 / FPS;
    const t = saying.t, hold = t < 1.4 ? t / 1.4 : t < 7.5 ? 1 : 0;
    sim.say(null, hold);
    if (t >= 7.5) saying = null;
  }
  // Changing form: fade out, switch, fade back in.
  formClock += 1 / FPS;
  if (fading === 0 && formClock > formFor) fading = -1;
  if (fading !== 0) {
    fade += (fading * 1) / (1.2 * FPS);
    if (fade <= 0) shift();
    else if (fade >= 1) (fade = 1), (fading = 0);
  }
  sim.heat(heatX, heatAmp);
  sim.advance(SPEED / FPS);
  draw();
  timer = setTimeout(tick, 1000 / FPS);
}

/** Become something else: any form but the current one (or the one named). */
function shift(to) {
  const others = FORMS.filter((f) => f !== form);
  form = to && FORMS.includes(to) ? to : others[Math.floor(Math.random() * others.length)];
  fade = 0;
  fading = 1;
  formClock = 0;
  formFor = 45 + Math.random() * 45;
  parts = null;
  trail?.getContext("2d").clearRect(0, 0, trail.width, trail.height);
}

function build() {
  const cssW = W / dpr, aspect = W / Math.max(1, H);
  const nx = cssW <= 500 ? 64 : cssW <= 1400 ? 128 : 256;
  const ny = Math.max(16, Math.min(128, Math.round(nx / aspect)));
  sim = makeSim(nx, ny, aspect, 7);
  sim.advance(6); // start mid-eruption, plumes already rising, not a flat floor
}

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === "init") {
    canvas = m.canvas;
    ctx = canvas.getContext("2d");
  }
  if (m.type === "init" || m.type === "resize") {
    dpr = Math.min(2, m.dpr || 1);
    const w = Math.max(1, Math.round(m.w * dpr)), h = Math.max(1, Math.round(m.h * dpr));
    const rebuild = !sim || Math.abs(w / h - W / Math.max(1, H)) > 0.12 || Math.abs(w - W) / Math.max(1, W) > 0.3;
    W = canvas.width = w;
    H = canvas.height = h;
    if (rebuild) build();
    draw();
  } else if (m.type === "run") {
    if (m.on === running) return;
    running = m.on;
    clearTimeout(timer);
    if (running) tick();
  } else if (m.type === "still") {
    running = false;
    clearTimeout(timer);
    fade = 1;
    fading = 0;
    sim?.advance(4);
    draw();
  } else if (m.type === "heat") {
    heatX = m.x;
    heatAmp = m.amp;
  } else if (m.type === "shift") {
    if (fading === 0) fading = -1;
    if (m.to) shift(m.to);
  } else if (m.type === "avoid") {
    avoid = Array.isArray(m.rects) ? m.rects : [];
  } else if (m.type === "kick") {
    sim?.kick(m.x, m.y, m.s);
  } else if (m.type === "say") {
    if (!sim || saying) return;
    const mask = sayMask(m.text, m.rect);
    if (!mask) return self.postMessage({ type: "said", ok: false });
    sim.say(mask, 0);
    saying = { t: 0, px: [m.rect.x * dpr, m.rect.y * dpr, m.rect.w * dpr, m.rect.h * dpr] };
    self.postMessage({ type: "said", ok: true });
  }
};
