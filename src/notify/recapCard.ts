// The recap as an image, in the owner's Enhalation design language (Mocha): ground and ink from
// Catppuccin Mocha, glass panels, the warm core (halo peach -> pink, mauve bleed) for the one big
// moment, a single teal spark, Bricolage Grotesque for display, Geist for text, Geist Mono for
// numbers that align, and grain over everything.
//
// Satori lays it out as SVG (it measures text with the bundled fonts); the grain is added as an SVG
// turbulence filter, which Satori can't express; resvg (WebAssembly) rasterises it to PNG. Discord
// can't show SVG inline, so the PNG is what gets posted.

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import satori from "satori";
import { log } from "../log.ts";
import type { Catalog, CatalogNames } from "../catalog.ts";
import type { MatchRecap, RecapPlayer } from "../recap.ts";
import { teamByAcs, teamResult } from "../recap.ts";
import { fill, S } from "../strings.ts";
import { type Captions, type Judgement, METRIC_NAME, metricValue, PLACE_NAME, type Verdict } from "../verdict.ts";
import type { RrState } from "./recapMessage.ts";
import { queueName } from "./recapMessage.ts";

/** Enhalation Mocha tokens (btw-arch-dots theme/enhalation/tokens.json, resolved). */
export const T = {
  ground: "#1e1e2e",
  groundSunken: "#181825",
  groundDeep: "#11111b",
  ink: "#cdd6f4",
  inkMuted: "#a6adc8",
  line: "#45475a",
  lineStrong: "#6c7086",
  accent: "#cba6f7",
  halo1: "#fab387",
  halo2: "#f5c2e7",
  halo3: "#cba6f7",
  spark: "#94e2d5",
  onHalo: "#11111b",
  glassFill: "#232334d6",
  glassFillStrong: "#232334eb",
  glassEdge: "#f5e0dc29",
  success: "#a6e3a1",
  successSoft: "#a6e3a11f",
  danger: "#f38ba8",
  dangerSoft: "#f38ba81f",
  glassFloat: "0 30px 60px -20px #08080de6, 0 12px 24px -12px #08080d99",
  haloGlow: "0 10px 34px -8px #cba6f780, 0 6px 22px -8px #fab38766",
  grain: 0.14,
} as const;

export const WIDTH = 1400;
/** Modes scored in kills or levels, not rounds. */
const POINTS_QUEUES = new Set(["hurm", "deathmatch", "ggteam"]);
// Satori sizes boxes the CSS default way (content-box): padding and borders sit outside a width.
const PAD = 48;
const TABLE_PAD = 24;
/** Scoreboard columns, in px; the RR column takes what's left. Every row and the header share them. */
const COL = { bar: 4, icon: 40, name: 250, kda: 130, acs: 64, adr: 64, taken: 76, hsbl: 128, fkfd: 96, k4: 48, ace: 60 } as const;
const COL_GAP = 14;
const TABLE_INNER = WIDTH - 2 * PAD - 2 * TABLE_PAD - 2;
const RR_WIDTH = TABLE_INNER - Object.values(COL).reduce((a, b) => a + b, 0) - 11 * COL_GAP;
const FONT_DIR = process.env.FONT_DIR ?? "fonts";

export interface CardInput {
  recap: MatchRecap;
  tracked: string[];
  rr: Record<string, RrState>;
  names: CatalogNames | null;
  /** Riot IDs the bot knows (by PUUID), for players whose name Riot's match data leaves blank. */
  riotNames?: Record<string, string>;
  late?: boolean;
  /** Images as data URIs, fetched by loadArt. */
  art?: CardArt;
  timeZone?: string;
}

export interface CardArt {
  map: string | null;
  agents: Record<string, string>;
}

// ---------- fonts and wasm, loaded once ----------

export type FontSpec = { name: string; data: ArrayBuffer; weight: 400 | 500 | 600 | 800; style: "normal" };
let fontsPromise: Promise<FontSpec[]> | null = null;
let wasmPromise: Promise<void> | null = null;

export function fonts(): Promise<FontSpec[]> {
  fontsPromise ??= Promise.all(
    (
      [
        ["Bricolage", "BricolageGrotesque-ExtraBold.ttf", 800],
        ["Geist", "Geist-Regular.ttf", 400],
        ["Geist", "Geist-Medium.ttf", 500],
        ["Geist", "Geist-SemiBold.ttf", 600],
        ["Geist Mono", "GeistMono-Regular.ttf", 400],
        ["Geist Mono", "GeistMono-Medium.ttf", 500],
        ["Geist Mono", "GeistMono-SemiBold.ttf", 600],
      ] as const
    ).map(async ([name, file, weight]) => {
      const buf = await readFile(join(FONT_DIR, file));
      return { name, data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer, weight, style: "normal" as const };
    }),
  );
  return fontsPromise;
}

export function wasm(): Promise<void> {
  wasmPromise ??= (async () => {
    const path = Bun.resolveSync("@resvg/resvg-wasm/index_bg.wasm", import.meta.dir);
    await initWasm(await readFile(path));
  })();
  return wasmPromise;
}

/** A PNG decoded to a small RGBA grid (size x size, letterboxed), through the renderer the cards already use. */
export async function pixelsOf(png: Uint8Array, size = 40): Promise<Uint8Array> {
  await wasm();
  const href = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><image width="${size}" height="${size}" preserveAspectRatio="xMidYMid meet" xlink:href="${href}"/></svg>`;
  return new Resvg(svg).render().pixels;
}

// ---------- characters the bundled fonts don't have ----------
// Riot IDs can be in any script (CJK, Thai, symbols, emoji). Satori asks for what it can't draw; the
// glyphs come from Google Fonts' Noto families, subset to just those characters, and emoji from
// Twemoji. Cached for the process; a failure only leaves that character as a box.

const NOTO: Record<string, string> = {
  "ja-JP": "Noto Sans JP",
  "ko-KR": "Noto Sans KR",
  "zh-CN": "Noto Sans SC",
  "zh-TW": "Noto Sans TC",
  "zh-HK": "Noto Sans HK",
  "th-TH": "Noto Sans Thai",
  "ar-AR": "Noto Sans Arabic",
  "he-IL": "Noto Sans Hebrew",
  "bn-IN": "Noto Sans Bengali",
  "ta-IN": "Noto Sans Tamil",
  "te-IN": "Noto Sans Telugu",
  "ml-IN": "Noto Sans Malayalam",
  devanagari: "Noto Sans Devanagari",
  kannada: "Noto Sans Kannada",
  symbol: "Noto Sans Symbols 2",
  math: "Noto Sans Math",
  unknown: "Noto Sans",
};

const CJK = ["Noto Sans JP", "Noto Sans SC", "Noto Sans TC", "Noto Sans KR"];

/**
 * The families to try for a segment, best first. Han characters are shared between Chinese,
 * Japanese and Korean, and Satori's guess at the language can miss, so CJK and anything unknown
 * get the whole CJK set; Google leaves out a family that has none of the characters.
 */
function familiesFor(languageCode: string): string[] {
  // Ambiguous Han characters come as "ja-JP|zh-CN|zh-TW|zh-HK".
  const lang = languageCode.split("|")[0] ?? languageCode;
  const first = NOTO[lang] ?? "Noto Sans";
  if (CJK.includes(first)) return [first, ...CJK.filter((f) => f !== first)];
  if (lang === "unknown") return ["Noto Sans", ...CJK, "Noto Sans Symbols 2", "Noto Sans Math"];
  return [first];
}

const glyphCache = new Map<string, Promise<FontSpec[] | string>>();

/** A Noto family subset to `text`, as TTF (Google serves TTF to clients that don't ask for WOFF2). */
async function notoSubset(family: string, text: string, fetchFn: typeof fetch): Promise<FontSpec[]> {
  const css = await (await fetchFn(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}&text=${encodeURIComponent(text)}`, { signal: AbortSignal.timeout(8000) })).text();
  const url = css.match(/src: url\((.+?)\) format\('(?:opentype|truetype)'\)/)?.[1];
  if (!url) return [];
  const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
  if (!res.ok) return [];
  // Each subset holds only its own characters, so it needs its own name: two subsets under one
  // name would replace each other.
  return [{ name: `${family} ${text}`, data: await res.arrayBuffer(), weight: 400, style: "normal" }];
}

/** Twemoji's file name for an emoji: its code points in hex, without FE0F unless it joins (ZWJ). */
export function emojiCode(emoji: string): string {
  const cps = [...emoji].map((c) => (c.codePointAt(0) as number).toString(16));
  return (emoji.includes("\u200d") ? cps : cps.filter((c) => c !== "fe0f")).join("-");
}

export function loadGlyphs(fetchFn: typeof fetch = fetch) {
  return (languageCode: string, segment: string): Promise<FontSpec[] | string> => {
    const key = `${languageCode}\u0000${segment}`;
    let found = glyphCache.get(key);
    if (!found) {
      found =
        languageCode === "emoji"
          ? fetchImage(`https://cdn.jsdelivr.net/gh/jdecked/twemoji@15.1.0/assets/svg/${emojiCode(segment)}.svg`, fetchFn).then((d) => d ?? "")
          : Promise.all(familiesFor(languageCode).map((f) => notoSubset(f, segment, fetchFn).catch(() => []))).then((all) => all.flat());
      glyphCache.set(key, found);
    }
    return found;
  };
}

// ---------- images ----------

const imageCache = new Map<string, string>();
/** URL -> when a failed download may be tried again. A failure isn't remembered for long: a timeout
 * while a card fetched ten images at once left an agent icon blank on every card until a restart. */
const imageFailed = new Map<string, number>();
export const IMAGE_RETRY_AFTER_MS = 5 * 60_000;

/**
 * Where downloaded images are kept on disk, so they survive restarts and a slow valorant-api.com:
 * the data volume (never in the repo: they're Riot's images). ART_DIR overrides it; "" turns it off.
 */
let artDir = process.env.ART_DIR ?? "data/art";

/** Where images are kept on disk; "" keeps them in memory only (tests). */
export function setArtDir(dir: string): void {
  artDir = dir;
}

function artPath(key: string): string | null {
  return artDir ? join(artDir, `${createHash("sha256").update(key).digest("hex").slice(0, 32)}.txt`) : null;
}

/** A size to cut an image to (cover, centred), as the card draws it: a map splash is 1920×1080 and up to 9 MB; the card shows a faded strip. */
export interface Fit {
  width: number;
  height: number;
}

/**
 * The map backdrop's strip, in the proportions compose() draws it (1400×300) at half the size: it's
 * drawn at 24% opacity under a fade, so the card stretching it doesn't show, and it keeps the image small.
 */
export const MAP_FIT: Fit = { width: WIDTH / 2, height: 150 };

let cutting: Promise<unknown> = Promise.resolve();

/**
 * The image cut to `fit` (cover, centred), as a PNG data URI, drawn by resvg like the card itself.
 * One at a time: decoding a full splash grows resvg's WebAssembly memory, which never shrinks (four
 * at once took the container from 120 MB to 359 MB). Only new maps get here; the rest come from disk.
 */
function cutTo(data: string, fit: Fit): Promise<string> {
  const run = cutting.then(async () => {
    await wasm();
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${fit.width}" height="${fit.height}"><image href="${data}" x="0" y="0" width="${fit.width}" height="${fit.height}" preserveAspectRatio="xMidYMid slice"/></svg>`;
    const png = new Resvg(svg).render().asPng();
    return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
  });
  cutting = run.catch(() => {});
  return run;
}

/** Forget what's in memory (tests: as after a restart). */
export function forgetImages(): void {
  imageCache.clear();
  imageFailed.clear();
}

/**
 * An image URL as a data URI: from memory, else from disk, else downloaded (tried twice), cut to
 * `fit` when given, and kept on disk and in memory. Null if it can't be had; a failure is retried
 * after a few minutes.
 */
export async function fetchImage(url: string | undefined, fetchFn: typeof fetch = fetch, now: () => number = Date.now, fit?: Fit): Promise<string | null> {
  if (!url) return null;
  const key = fit ? `${url}#${fit.width}x${fit.height}` : url;
  const hit = imageCache.get(key);
  if (hit) return hit;
  const path = artPath(key);
  const stored = path ? await readFile(path, "utf8").catch(() => null) : null;
  if (stored?.startsWith("data:")) {
    imageCache.set(key, stored);
    return stored;
  }
  if ((imageFailed.get(url) ?? 0) > now()) return null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetchFn(url, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(String(res.status));
      const type = res.headers.get("content-type") ?? "image/png";
      const raw = `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
      const data = fit ? await cutTo(raw, fit) : raw;
      imageCache.set(key, data);
      imageFailed.delete(url);
      if (path) {
        await mkdir(artDir, { recursive: true }).catch(() => {});
        await writeFile(path, data).catch((err: unknown) => log.warn("could not keep an image on disk", { error: err }));
      }
      return data;
    } catch {
      // One more try, then leave it for a while.
    }
  }
  imageFailed.set(url, now() + IMAGE_RETRY_AFTER_MS);
  return null;
}

/**
 * Every agent icon and map splash the catalog names, downloaded ahead of time (four at a time), so
 * cards never wait on valorant-api.com. Ones already on disk are skipped. Returns how many it has.
 */
export async function warmArt(names: CatalogNames | null, fetchFn: typeof fetch = fetch): Promise<{ have: number; of: number }> {
  const icons = [...new Set(Object.values(names?.agentIcons ?? {}))].map((url) => ({ url, fit: undefined as Fit | undefined }));
  const maps = [...new Set(Object.values(names?.mapArt ?? {}))].map((url) => ({ url, fit: MAP_FIT as Fit | undefined }));
  const queue = [...icons, ...maps];
  const of = queue.length;
  let have = 0;
  const worker = async () => {
    for (let job = queue.shift(); job; job = queue.shift()) if (await fetchImage(job.url, fetchFn, Date.now, job.fit)) have++;
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { have, of };
}

/** The map backdrop and every agent's icon in the match. Missing ones are left out, never fatal. */
export async function loadArt(recap: MatchRecap, names: CatalogNames | null, fetchFn: typeof fetch = fetch): Promise<CardArt> {
  const key = recap.mapId;
  const mapUrl = names?.mapArt?.[key] ?? names?.mapArt?.[key.toLowerCase()];
  const agentIds = [...new Set(recap.players.map((p) => p.agentId))];
  const [map, ...icons] = await Promise.all([fetchImage(mapUrl, fetchFn, Date.now, MAP_FIT), ...agentIds.map((id) => fetchImage(names?.agentIcons?.[id], fetchFn))]);
  const agents: Record<string, string> = {};
  agentIds.forEach((id, i) => {
    const icon = icons[i];
    if (icon) agents[id] = icon;
  });
  return { map: map ?? null, agents };
}

// ---------- layout ----------

export type Node = { type: string; props: Record<string, unknown> };
type Child = Node | string | null | false | undefined;

/** A Satori element. Every div with more than one child is a flex box. */
export function el(type: string, style: Record<string, unknown>, ...children: Child[]): Node {
  const kids = children.filter((c): c is Node | string => c !== null && c !== false && c !== undefined);
  return { type, props: { style: { display: "flex", ...style }, children: kids.length === 1 ? kids[0] : kids } };
}

function img(src: string, style: Record<string, unknown>): Node {
  return { type: "img", props: { src, style } };
}

export const mono = { fontFamily: "Geist Mono" };
export const sans = { fontFamily: "Geist" };

export function overline(text: string, color: string = T.inkMuted): Node {
  return el("div", { ...mono, fontSize: 15, fontWeight: 500, letterSpacing: 2.4, textTransform: "uppercase", color }, text);
}

function agentIcon(art: CardArt | undefined, p: RecapPlayer, size: number, radius: number): Node {
  const src = art?.agents[p.agentId];
  return src
    ? img(src, { width: size, height: size, borderRadius: radius, backgroundColor: T.groundSunken })
    : el("div", { width: size, height: size, borderRadius: radius, backgroundColor: T.line });
}

export function cardTree(input: CardInput): Node {
  const { recap, tracked, names, art } = input;
  const result = teamResult(recap, tracked);
  const map = recap.mapName ?? names?.maps[recap.mapId] ?? names?.maps[recap.mapId.toLowerCase()] ?? "Unknown map";
  const agentName = (p: RecapPlayer) => names?.agents[p.agentId] ?? "Agent";
  const rank = (tier: number) => names?.ranks[String(tier)] ?? `Tier ${tier}`;
  const riotName = (p: RecapPlayer) => p.riotName ?? input.riotNames?.[p.puuid] ?? null;
  const shortName = (p: RecapPlayer) => (riotName(p) ?? agentName(p)).split("#")[0] as string;
  const kda = (p: RecapPlayer) => (p.kills === null ? "—" : `${p.kills}/${p.deaths}/${p.assists}`);
  const topAcs = Math.max(...recap.players.map((p) => p.acs ?? -1));

  const word = (!result ? S().match : result.kind === "victory" ? S().victory : result.kind === "defeat" ? S().defeat : result.kind === "draw" ? S().draw : S().split).toUpperCase();
  // The warm core is the one big moment: a win. A loss reads in danger, a draw or split on glass.
  const pill =
    result?.kind === "victory"
      ? { backgroundImage: `linear-gradient(135deg, ${T.halo1}, ${T.halo2})`, color: T.onHalo, boxShadow: T.haloGlow }
      : result?.kind === "defeat"
        ? { backgroundColor: T.dangerSoft, color: T.danger, border: `1px solid ${T.danger}55` }
        : { backgroundColor: T.glassFill, color: T.ink, border: `1px solid ${T.glassEdge}` };

  const when = new Date(recap.startedAt).toLocaleString("en-GB", { timeZone: input.timeZone, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

  // ---- header ----
  const header = el(
    "div",
    { flexDirection: "column", gap: 10 },
    el("div", { alignItems: "center", gap: 20 },
      el("div", { ...mono, fontSize: 22, fontWeight: 600, letterSpacing: 3, padding: "10px 22px", borderRadius: 18, ...pill }, word),
      result ? el("div", { fontFamily: "Bricolage", fontWeight: 800, fontSize: 84, lineHeight: 1, color: T.ink, letterSpacing: -2 }, result.score) : null,
    ),
    el("div", { alignItems: "baseline", gap: 16, marginTop: 4 },
      el("div", { fontFamily: "Bricolage", fontWeight: 800, fontSize: 46, color: T.ink, letterSpacing: -1 }, map),
      el("div", { ...sans, fontSize: 22, color: T.inkMuted }, [queueName(recap.queue), recap.lengthMinutes ? `${recap.lengthMinutes} ${S().minutes}` : "", when].filter(Boolean).join("  ·  ")),
    ),
  );

  // ---- scoreboards: full width, the tracked team first; every player gets every stat ----
  const teamIds = recap.teams.map((t) => t.teamId);
  const ours = result && result.kind !== "split" ? result.teamId : null;
  const ordered = ours ? [ours, ...teamIds.filter((t) => t !== ours)] : teamIds;
  const n = (v: number | null | undefined, suffix = "") => (v === null || v === undefined ? "—" : `${v}${suffix}`);
  const cell = (width: number, value: string, style: Record<string, unknown> = {}) =>
    el("div", { ...mono, fontSize: 20, color: T.ink, width, justifyContent: "flex-end", ...style }, value);
  const head = (width: number, label: string, align = "flex-end") => el("div", { width, justifyContent: align }, overline(label));

  const rrCell = (p: RecapPlayer) => {
    if (!tracked.includes(p.puuid)) return el("div", { width: RR_WIDTH });
    const rr = input.rr[p.puuid];
    if (rr && rr !== "none" && rr !== "pending")
      return el("div", { width: RR_WIDTH, flexDirection: "column", alignItems: "flex-end" },
        el("div", { ...mono, fontSize: 20, fontWeight: 600, color: rr.earned >= 0 ? T.success : T.danger }, `${rr.earned >= 0 ? "+" : "−"}${Math.abs(rr.earned)} RR`),
        el("div", { ...sans, fontSize: 14, color: T.inkMuted }, `${rank(rr.tierAfter)} · ${rr.after}`),
      );
    return el("div", { width: RR_WIDTH, justifyContent: "flex-end", ...mono, fontSize: 18, color: T.inkMuted }, rr === "pending" ? "RR …" : "");
  };

  const row = (p: RecapPlayer) => {
    const isTracked = tracked.includes(p.puuid);
    const isTop = p.acs !== null && p.acs === topAcs;
    const name = riotName(p);
    const tag = name?.includes("#") ? `#${name.split("#")[1]} · ` : "";
    return el(
      "div",
      { alignItems: "center", gap: COL_GAP, padding: "8px 0", borderRadius: 14, backgroundColor: isTracked ? "#cba6f71a" : "transparent" },
      el("div", { width: COL.bar, height: 34, borderRadius: 2, backgroundColor: isTracked ? T.accent : "transparent" }),
      agentIcon(art, p, COL.icon, 10),
      el("div", { width: COL.name, flexDirection: "column" },
        el("div", { alignItems: "center", gap: 8 },
          el("div", { ...sans, fontSize: 21, fontWeight: isTracked ? 600 : 500, color: isTracked ? T.accent : T.ink, overflow: "hidden", whiteSpace: "nowrap", maxWidth: COL.name - 24 }, shortName(p).slice(0, 18)),
          // The one spark per view: the match's top ACS.
          isTop ? el("div", { width: 10, height: 10, borderRadius: 9999, backgroundColor: T.spark }) : null,
        ),
        el("div", { ...sans, fontSize: 14, color: T.inkMuted, overflow: "hidden", whiteSpace: "nowrap" }, `${tag}${agentName(p)}`.slice(0, 40)),
      ),
      cell(COL.kda, kda(p), { color: T.inkMuted }),
      cell(COL.acs, n(p.acs), { fontWeight: 600 }),
      cell(COL.adr, n(p.adr)),
      cell(COL.taken, n(p.damageTaken), { color: T.inkMuted }),
      // Where their hits landed: head, body, legs (% of hits).
      cell(COL.hsbl, p.hsPercent === null ? "—" : `${p.hsPercent}/${n(p.bodyPercent)}/${n(p.legPercent)}`),
      cell(COL.fkfd, p.firstKills === undefined ? "—" : `${p.firstKills}·${p.firstDeaths}`),
      cell(COL.k4, p.fourKs ? String(p.fourKs) : p.fourKs === 0 ? "·" : "—", { color: p.fourKs ? T.ink : T.lineStrong }),
      // Aces get the warm core: the rarest moment on the card.
      cell(COL.ace, p.aces ? String(p.aces) : p.aces === 0 ? "·" : "—", p.aces ? { color: T.halo1, fontWeight: 600 } : { color: T.lineStrong }),
      rrCell(p),
    );
  };

  const table = (teamId: string, i: number) => {
    const team = recap.teams.find((t) => t.teamId === teamId);
    const label = ours ? (i === 0 ? S().yourTeam : S().enemyTeam) : fill(S().team, { id: teamId });
    return el(
      "div",
      { flexDirection: "column", padding: `18px ${TABLE_PAD}px`, borderRadius: 26, backgroundColor: T.glassFillStrong, border: `1px solid ${T.glassEdge}`, boxShadow: i === 0 ? T.glassFloat : "none" },
      el("div", { alignItems: "center", gap: COL_GAP, marginBottom: 6 },
        el("div", { width: COL.bar + COL_GAP + COL.icon + COL_GAP + COL.name, alignItems: "baseline", gap: 14 },
          overline(label, T.ink),
          el("div", { ...mono, fontSize: 16, fontWeight: 600, color: team?.won ? T.success : T.inkMuted }, team ? `${team.roundsWon} ${POINTS_QUEUES.has(recap.queue) ? S().points : S().rounds}` : ""),
        ),
        head(COL.kda, "K/D/A"), head(COL.acs, "ACS"), head(COL.adr, "ADR"), head(COL.taken, "TAKEN"), head(COL.hsbl, "H/B/L %"),
        head(COL.fkfd, "FK·FD"), head(COL.k4, "4K"), head(COL.ace, "ACE"), head(RR_WIDTH, tracked.length ? "RR" : ""),
      ),
      ...teamByAcs(recap, teamId).map(row),
    );
  };

  const footer = el(
    "div",
    { justifyContent: "space-between", marginTop: 4 },
    overline(`daily-drip · match ${recap.matchId.slice(0, 8)}${input.late ? " · late" : ""}`, T.lineStrong),
    el("div", { alignItems: "center", gap: 18 },
      overline(S().legendHint, T.lineStrong),
      el("div", { alignItems: "center", gap: 8 }, el("div", { width: 10, height: 10, borderRadius: 9999, backgroundColor: T.spark }), overline("top ACS", T.lineStrong)),
    ),
  );

  return el(
    "div",
    {
      width: WIDTH - 2 * PAD,
      flexDirection: "column",
      // The ground and the map backdrop are drawn underneath by compose(): Satori paints absolute
      // children above their siblings, which washed out the header.
      // The Halo: warm core top-left (peach, pink), the mauve bleed, and the cool teal counter-glow.
      backgroundImage: [
        `radial-gradient(circle at 8% 0%, ${T.halo1}55 0%, transparent 38%)`,
        `radial-gradient(circle at 30% 6%, ${T.halo2}40 0%, transparent 34%)`,
        `radial-gradient(circle at 52% 0%, ${T.halo3}38 0%, transparent 40%)`,
        `radial-gradient(circle at 100% 100%, ${T.spark}1f 0%, transparent 38%)`,
      ].join(", "),
      padding: PAD,
      gap: 22,
      position: "relative",
    },
    header,
    ...ordered.slice(0, 2).map(table),
    footer,
  );
}

const BACKDROP_HEIGHT = 300;

/**
 * The final SVG, bottom to top: the ground, the map's splash faded into it, Satori's card, and the
 * grain (Enhalation's grain.svg: feTurbulence .85, 3 octaves, stitched) over everything.
 */
export function compose(card: string, width: number, height: number, map: string | null): string {
  const inner = card.replace(/^<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "");
  const backdrop = map
    ? `<image href="${map}" x="0" y="0" width="${width}" height="${BACKDROP_HEIGHT}" preserveAspectRatio="xMidYMid slice" opacity="0.24"/>` +
      `<linearGradient id="dd-fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${T.ground}" stop-opacity="0.1"/><stop offset="1" stop-color="${T.ground}" stop-opacity="1"/></linearGradient>` +
      `<rect width="${width}" height="${BACKDROP_HEIGHT}" fill="url(#dd-fade)"/>`
    : "";
  const grain =
    `<filter id="dd-grain" x="0" y="0" width="100%" height="100%"><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch"/>` +
    `<feColorMatrix type="saturate" values="0"/></filter>` +
    `<rect width="${width}" height="${height}" filter="url(#dd-grain)" opacity="${T.grain}" style="mix-blend-mode:overlay"/>`;
  return (
    `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">` +
    `<rect width="${width}" height="${height}" fill="${T.ground}"/>${backdrop}<g>${inner}</g>${grain}</svg>`
  );
}

/** The card as SVG (for tests and previews) and as PNG (for Discord). */
export async function renderRecapCard(input: CardInput, scale = 1): Promise<{ svg: string; png: Uint8Array; height: number }> {
  const [loadedFonts] = await Promise.all([fonts(), wasm()]);
  const tree = cardTree(input);
  // Satori needs a height: measure first at a generous one, then trim to the content.
  const svg0 = await satori(tree as never, { width: WIDTH, fonts: loadedFonts, loadAdditionalAsset: loadGlyphs() as never });
  const height = Number(svg0.match(/height="(\d+(?:\.\d+)?)"/)?.[1] ?? 900);
  const svg = compose(svg0, WIDTH, height, input.art?.map ?? null);
  const png = new Resvg(svg, { fitTo: { mode: "zoom", value: scale }, background: T.ground }).render().asPng();
  return { svg, png, height };
}

// ---------- the blame and praise cards ----------

/** "2491" -> "2,491". */
const credits = (n: number) => new Intl.NumberFormat("en-US").format(n);

/**
 * The lines under a player's numbers on the blame and praise cards: their agent's signature and
 * ultimate with how often they used them, aces and AFK rounds when there were any, and their money.
 */
export function extras(p: RecapPlayer, names: CatalogNames | null): Node[] {
  const out: Node[] = [];
  const chip = (text: string, color: string = T.ink) => el("div", { ...sans, fontSize: 18, color, padding: "4px 12px", borderRadius: 9999, backgroundColor: T.glassFill, border: `1px solid ${T.glassEdge}` }, text);
  const ab = names?.abilities?.[p.agentId];
  const chips: Node[] = [];
  if (p.abilities && ab?.ability2) chips.push(chip(`${ab.ability2} ×${p.abilities.ability2}`));
  if (p.abilities && ab?.ultimate) chips.push(chip(`${ab.ultimate} ×${p.abilities.ultimate}`, p.abilities.ultimate === 0 ? T.danger : T.ink));
  if (p.aces) chips.push(chip(`Ace ×${p.aces}`, T.halo1));
  if (p.afkRounds) chips.push(chip(`AFK ${p.afkRounds} round${p.afkRounds === 1 ? "" : "s"}`, T.danger));
  if (chips.length) out.push(el("div", { gap: 10, flexWrap: "wrap" }, ...chips));
  const e = p.economy;
  if (e) {
    const gun = (w: string | null) => (w ? (names?.weapons?.[w] ?? w) : "—");
    const buy = e.buy ? gun(e.buy) : (e.buyGuns ?? 0) > 1 ? `mixed (${e.buyGuns} guns)` : "—";
    const parts = [
      e.avgSpent !== null ? `Spends ${credits(e.avgSpent)}/round` : null,
      e.avgLoadout != null ? `carries ${credits(e.avgLoadout)}` : null,
      `Pistol ${gun(e.pistol)}`,
      `Eco ${gun(e.eco)}`,
      `Buy ${buy}`,
    ].filter(Boolean);
    out.push(el("div", { ...mono, fontSize: 16, color: T.inkMuted }, parts.join("  ·  ")));
  }
  return out;
}

// ---------- the verdict card (praise and blame) ----------

export interface VerdictCardInput {
  verdict: Verdict;
  captions: Captions;
  names: CatalogNames | null;
  /** Riot IDs the bot knows, for blank names. */
  riotNames?: Record<string, string>;
  art?: CardArt;
}

const VERDICT_WIDTH = 1200;

export function verdictTree(input: VerdictCardInput): Node {
  const { verdict: v, names, art } = input;
  const map = v.recap.mapName ?? names?.maps[v.recap.mapId] ?? names?.maps[v.recap.mapId.toLowerCase()] ?? "Unknown map";
  const mine = v.recap.teams.find((t) => t.teamId === v.teamId);
  const theirs = v.recap.teams.find((t) => t.teamId !== v.teamId);
  const agentName = (p: RecapPlayer) => names?.agents[p.agentId] ?? "Agent";
  const riotName = (p: RecapPlayer) => p.riotName ?? input.riotNames?.[p.puuid] ?? null;
  const panels = [
    v.best ? { p: v.best, label: "MVP", emoji: "👑", caption: input.captions.best, warm: true } : null,
    v.worst ? { p: v.worst, label: PLACE_NAME[v.metric].bottom, emoji: "💀", caption: input.captions.worst, warm: false } : null,
  ].filter((x) => x !== null);
  const inner = VERDICT_WIDTH - 2 * PAD;
  const panelWidth = panels.length === 2 ? (inner - 24) / 2 - 2 * 28 - 2 : inner - 2 * 28 - 2;

  const panel = (x: (typeof panels)[number]) => {
    const name = riotName(x.p);
    const stat = (label: string, value: string) =>
      el("div", { flexDirection: "column", gap: 2 }, overline(label), el("div", { ...mono, fontSize: 26, fontWeight: 600, color: T.ink }, value));
    return el(
      "div",
      {
        width: panelWidth,
        flexDirection: "column",
        gap: 18,
        padding: 28,
        borderRadius: 26,
        ...(x.warm
          ? { backgroundImage: `linear-gradient(160deg, ${T.halo1}33, ${T.halo2}1f 45%, ${T.glassFillStrong} 80%)`, border: `1px solid ${T.halo1}66`, boxShadow: T.haloGlow }
          : { backgroundColor: T.dangerSoft, border: `1px solid ${T.danger}55`, boxShadow: T.glassFloat }),
      },
      el("div", { alignItems: "center", justifyContent: "space-between" },
        el("div", { ...mono, fontSize: 20, fontWeight: 600, letterSpacing: 3, textTransform: "uppercase", color: x.warm ? T.halo1 : T.danger }, x.label),
        el("div", { fontSize: 56 }, x.emoji),
      ),
      el("div", { alignItems: "center", gap: 22 },
        agentIcon(art, x.p, 112, 24),
        el("div", { flexDirection: "column", gap: 4 },
          el("div", { fontFamily: "Bricolage", fontWeight: 800, fontSize: 42, color: T.ink, letterSpacing: -1 }, (name ?? agentName(x.p)).split("#")[0]?.slice(0, 18) ?? ""),
          el("div", { ...sans, fontSize: 20, color: T.inkMuted }, `${name?.includes("#") ? `#${name.split("#")[1]} · ` : ""}${agentName(x.p)}`),
        ),
      ),
      // Two panels share the width: with the score shown, the damage taken makes room for it.
      el("div", { gap: 18, justifyContent: "space-between" },
        ...(x.p.perf != null ? [stat("Score", String(x.p.perf))] : []),
        stat("ACS", String(x.p.acs ?? "—")),
        stat("K/D/A", x.p.kills === null ? "—" : `${x.p.kills}/${x.p.deaths}/${x.p.assists}`),
        stat("ADR", String(x.p.adr ?? "—")),
        ...(x.p.perf != null && panels.length === 2 ? [] : [stat("Taken", String(x.p.damageTaken ?? "—"))]),
        stat("H/B/L %", x.p.hsPercent === null ? "—" : `${x.p.hsPercent}/${x.p.bodyPercent ?? "—"}/${x.p.legPercent ?? "—"}`),
      ),
      ...extras(x.p, names),
      x.caption ? el("div", { ...sans, fontSize: 24, lineHeight: 1.35, color: T.ink }, `“${x.caption}”`) : null,
    );
  };

  return el(
    "div",
    {
      width: inner,
      flexDirection: "column",
      gap: 26,
      padding: PAD,
      backgroundImage: [
        `radial-gradient(circle at 8% 0%, ${T.halo1}55 0%, transparent 38%)`,
        `radial-gradient(circle at 30% 6%, ${T.halo2}40 0%, transparent 34%)`,
        `radial-gradient(circle at 100% 100%, ${T.danger}24 0%, transparent 40%)`,
      ].join(", "),
    },
    el("div", { flexDirection: "column", gap: 6 },
      overline("The verdict", T.ink),
      el("div", { alignItems: "baseline", gap: 16 },
        el("div", { fontFamily: "Bricolage", fontWeight: 800, fontSize: 52, color: T.ink, letterSpacing: -1 }, map),
        el("div", { ...sans, fontSize: 22, color: T.inkMuted }, [mine && theirs ? `${mine.roundsWon}–${theirs.roundsWon}` : "", queueName(v.recap.queue)].filter(Boolean).join("  ·  ")),
      ),
    ),
    el("div", { gap: 24 }, ...panels.map(panel)),
    overline(`daily-drip · ranked by ${METRIC_NAME[v.metric]} ${v.pool === "squad" ? `among the squad (${v.ranked.length})` : "across the whole team"} · match ${v.recap.matchId.slice(0, 8)}`, T.lineStrong),
  );
}

export async function renderVerdictCard(input: VerdictCardInput): Promise<Uint8Array> {
  const [loadedFonts] = await Promise.all([fonts(), wasm()]);
  const svg0 = await satori(verdictTree(input) as never, { width: VERDICT_WIDTH, fonts: loadedFonts, loadAdditionalAsset: loadGlyphs() as never });
  const height = Number(svg0.match(/height="(\d+(?:\.\d+)?)"/)?.[1] ?? 700);
  return new Resvg(compose(svg0, VERDICT_WIDTH, height, input.art?.map ?? null), { background: T.ground }).render().asPng();
}

// ---------- the judgement card (/blame player, /praise player) ----------

export interface JudgementCardInput {
  judgement: Judgement;
  line: string;
  names: CatalogNames | null;
  riotNames?: Record<string, string>;
  art?: CardArt;
}

export function judgementTree(input: JudgementCardInput): Node {
  const { judgement: j, names, art } = input;
  const p = j.target;
  const map = j.recap.mapName ?? names?.maps[j.recap.mapId] ?? names?.maps[j.recap.mapId.toLowerCase()] ?? "Unknown map";
  const mine = j.recap.teams.find((t) => t.teamId === p.teamId);
  const theirs = j.recap.teams.find((t) => t.teamId !== p.teamId);
  const agentName = (x: RecapPlayer) => names?.agents[x.agentId] ?? "Agent";
  const nameOf = (x: RecapPlayer) => ((x.riotName ?? input.riotNames?.[x.puuid] ?? agentName(x)).split("#")[0] ?? "").slice(0, 18);
  const look = {
    top: { label: PLACE_NAME[j.metric].top, emoji: "👑", color: T.halo1, panel: { backgroundImage: `linear-gradient(160deg, ${T.halo1}33, ${T.halo2}1f 45%, ${T.glassFillStrong} 80%)`, border: `1px solid ${T.halo1}66`, boxShadow: T.haloGlow } },
    mid: { label: "Mid", emoji: "😐", color: T.accent, panel: { backgroundColor: T.glassFillStrong, border: `1px solid ${T.glassEdge}`, boxShadow: T.glassFloat } },
    bottom: { label: PLACE_NAME[j.metric].bottom, emoji: "💀", color: T.danger, panel: { backgroundColor: T.dangerSoft, border: `1px solid ${T.danger}55`, boxShadow: T.glassFloat } },
  }[j.standing];
  const inner = VERDICT_WIDTH - 2 * PAD;
  const ladderWidth = 360;
  const panelWidth = inner - 24 - ladderWidth - 2 * 28 - 2 - 2 * 20 - 2;
  const stat = (label: string, value: string) => el("div", { flexDirection: "column", gap: 2 }, overline(label), el("div", { ...mono, fontSize: 26, fontWeight: 600, color: T.ink }, value));
  const name = p.riotName ?? input.riotNames?.[p.puuid] ?? null;

  const panel = el(
    "div",
    { width: panelWidth, flexDirection: "column", gap: 18, padding: 28, borderRadius: 26, ...look.panel },
    el("div", { alignItems: "center", justifyContent: "space-between" },
      el("div", { flexDirection: "column", gap: 4 },
        el("div", { ...mono, fontSize: 22, fontWeight: 600, letterSpacing: 3, textTransform: "uppercase", color: look.color }, look.label),
        el("div", { ...mono, fontSize: 16, color: T.inkMuted }, `#${j.place} of ${j.ranked.length} on the team · #${j.lobbyPlace} of ${j.recap.players.length} in the lobby`),
      ),
      el("div", { fontSize: 64 }, look.emoji),
    ),
    el("div", { alignItems: "center", gap: 22 },
      agentIcon(art, p, 112, 24),
      el("div", { flexDirection: "column", gap: 4 },
        el("div", { fontFamily: "Bricolage", fontWeight: 800, fontSize: 44, color: T.ink, letterSpacing: -1 }, nameOf(p)),
        el("div", { ...sans, fontSize: 20, color: T.inkMuted }, `${name?.includes("#") ? `#${name.split("#")[1]} · ` : ""}${agentName(p)}`),
      ),
    ),
    el("div", { gap: 30 },
      ...(p.perf != null ? [stat("Score", String(p.perf))] : []),
      stat("ACS", String(p.acs ?? "—")),
      stat("K/D/A", p.kills === null ? "—" : `${p.kills}/${p.deaths}/${p.assists}`),
      stat("ADR", String(p.adr ?? "—")),
      stat("Taken", String(p.damageTaken ?? "—")),
      stat("H/B/L %", p.hsPercent === null ? "—" : `${p.hsPercent}/${p.bodyPercent ?? "—"}/${p.legPercent ?? "—"}`),
    ),
    ...extras(p, names),
    el("div", { ...sans, fontSize: 24, lineHeight: 1.35, color: T.ink }, `“${input.line}”`),
  );

  const pointed = j.culprit ?? j.hero;
  const ladder = el(
    "div",
    { width: ladderWidth, flexDirection: "column", gap: 6, padding: 20, borderRadius: 26, backgroundColor: T.glassFill, border: `1px solid ${T.glassEdge}` },
    el("div", { marginBottom: 6 }, overline(`${j.ranked.length > 5 ? "The lobby" : "The team"}, by ${j.metric === "perf" ? "score" : "ACS"}`, T.ink)),
    ...j.ranked.slice(0, 10).map((x, i) => {
      const isTarget = x.puuid === p.puuid;
      const isPointed = pointed?.puuid === x.puuid;
      return el(
        "div",
        { alignItems: "center", gap: 10, padding: "6px 8px", borderRadius: 12, backgroundColor: isTarget ? `${look.color}24` : "transparent", border: isPointed ? `1px dashed ${T.danger}88` : "1px solid transparent" },
        el("div", { ...mono, fontSize: 18, color: T.inkMuted, width: 26 }, `${i + 1}`),
        agentIcon(art, x, 32, 8),
        el("div", { ...sans, fontSize: 19, fontWeight: isTarget ? 600 : 400, color: isTarget ? look.color : T.ink, width: 180, overflow: "hidden", whiteSpace: "nowrap" }, nameOf(x)),
        el("div", { ...mono, fontSize: 18, fontWeight: 600, color: T.ink, width: 50, justifyContent: "flex-end" }, String(metricValue(x, j.metric) ?? "—")),
      );
    }),
  );

  return el(
    "div",
    {
      width: inner,
      flexDirection: "column",
      gap: 26,
      padding: PAD,
      backgroundImage: [
        `radial-gradient(circle at 8% 0%, ${T.halo1}55 0%, transparent 38%)`,
        `radial-gradient(circle at 30% 6%, ${T.halo2}40 0%, transparent 34%)`,
        `radial-gradient(circle at 100% 100%, ${j.standing === "bottom" ? T.danger : T.spark}24 0%, transparent 40%)`,
      ].join(", "),
    },
    el("div", { flexDirection: "column", gap: 6 },
      overline(j.mode === "blame" ? "The blame" : "The praise", T.ink),
      el("div", { alignItems: "baseline", gap: 16 },
        el("div", { fontFamily: "Bricolage", fontWeight: 800, fontSize: 52, color: T.ink, letterSpacing: -1 }, map),
        el("div", { ...sans, fontSize: 22, color: T.inkMuted }, [mine && theirs ? `${mine.roundsWon}–${theirs.roundsWon}` : "", queueName(j.recap.queue)].filter(Boolean).join("  ·  ")),
      ),
    ),
    el("div", { gap: 24, alignItems: "flex-start" }, panel, ladder),
    overline(`daily-drip · ranked by ${METRIC_NAME[j.metric]} · match ${j.recap.matchId.slice(0, 8)}`, T.lineStrong),
  );
}

export async function renderJudgementCard(input: JudgementCardInput): Promise<Uint8Array> {
  const [loadedFonts] = await Promise.all([fonts(), wasm()]);
  const svg0 = await satori(judgementTree(input) as never, { width: VERDICT_WIDTH, fonts: loadedFonts, loadAdditionalAsset: loadGlyphs() as never });
  const height = Number(svg0.match(/height="(\d+(?:\.\d+)?)"/)?.[1] ?? 700);
  return new Resvg(compose(svg0, VERDICT_WIDTH, height, input.art?.map ?? null), { background: T.ground }).render().asPng();
}

// ---------- the legend card: how to read the others ----------

const LEGEND_WIDTH = 1200;

/** The legend's words, English by default; the owner's lines file can replace any of them (its "legend"). */
export const DEFAULT_LEGEND = {
  title: "How to read the cards",
  table: "The recap table",
  kda: "Kills / deaths / assists.",
  acs: "Average combat score: damage, kills and multi-kills, per round.",
  adr: "Damage dealt per round.",
  taken: "Damage taken per round. Mostly deaths: up to about 150 each, so compare it with ADR.",
  hits: "Where your hits landed: head / body / legs.",
  fkfd: "Rounds where you got the first kill · died first.",
  multi: "Rounds with 4 kills · with all 5 enemies (an ace).",
  rr: "Rank rating won or lost (competitive), and your rank after.",
  onBot: "People on the bot (linked, or following their Riot ID).",
  topAcs: "The match's top ACS.",
  cards: "Blame and praise",
  score: "Performance Score, the game's own rating of a match, 0 to 500. Verdicts rank by it, or by ACS when it's missing.",
  top: "First on the team by score.",
  mid: "Neither first nor last.",
  bottom: "Last on the team by score.",
  signature: "The agent's signature ability (E): times used.",
  ultimate: "Their ultimate (X): times used; red when never.",
  aces: "Aces in the match.",
  afk: "Rounds the game marked them AFK.",
  afkChip: "AFK 2 rounds",
  money: "Credits spent a round (guns bought for teammates count) · the loadout they held.",
  moneyLabel: "Spends · carries",
  guns: "Most-held gun on pistol rounds, eco rounds (loadout under 2,500) and buy rounds; mixed = no favourite.",
  gunsLabel: "Pistol Eco Buy",
  praiseBlame: "👑 Praise · 💀 Blame: pick who, posted for everyone",
  coach: "🧠 Coach me: a tip, only for you",
  verdict: "🎲 Another line · ⚖️ Appeal: under a verdict",
};

export type LegendText = typeof DEFAULT_LEGEND;
let legendText: LegendText = DEFAULT_LEGEND;

/** Replace any of the legend's words (strings only; the rest keep the defaults), and redraw it next time. */
export function setLegendText(over: unknown): LegendText {
  const o = (typeof over === "object" && over !== null ? over : {}) as Record<string, unknown>;
  legendText = Object.fromEntries(Object.entries(DEFAULT_LEGEND).map(([k, d]) => [k, typeof o[k] === "string" && (o[k] as string).trim() ? (o[k] as string) : d])) as LegendText;
  legendPng = null;
  return legendText;
}

/** Every column, mark, chip and label on the recap, blame and praise cards, with what it means. */
export function legendTree(): Node {
  const L = legendText;
  const inner = LEGEND_WIDTH - 2 * PAD;
  const colWidth = (inner - 24) / 2 - 2 * 24 - 2;
  const tag = (node: Node) => el("div", { width: 210, justifyContent: "flex-start" }, node);
  const word = (text: string, color: string = T.ink) => el("div", { ...mono, fontSize: 19, fontWeight: 600, color }, text);
  const chip = (text: string, color: string = T.ink) => el("div", { ...sans, fontSize: 16, color, padding: "3px 10px", borderRadius: 9999, backgroundColor: T.glassFill, border: `1px solid ${T.glassEdge}` }, text);
  const row = (left: Node, meaning: string) =>
    el("div", { alignItems: "center", gap: 14, padding: "6px 0" }, tag(left), el("div", { ...sans, fontSize: 17, lineHeight: 1.3, color: T.inkMuted, width: colWidth - 224 }, meaning));
  const section = (title: string, ...rows: Node[]) =>
    el("div", { flexDirection: "column", gap: 2, padding: 24, borderRadius: 26, backgroundColor: T.glassFillStrong, border: `1px solid ${T.glassEdge}`, width: colWidth }, el("div", { marginBottom: 6 }, overline(title, T.ink)), ...rows);

  const table = section(
    L.table,
    row(word("K/D/A"), L.kda),
    row(word("ACS"), L.acs),
    row(word("ADR"), L.adr),
    row(word("TAKEN"), L.taken),
    row(word("H/B/L %"), L.hits),
    row(word("FK·FD"), L.fkfd),
    row(word("4K   ACE"), L.multi),
    row(word("+18 RR", T.success), L.rr),
    row(el("div", { width: 60, height: 26, borderRadius: 8, backgroundColor: "#cba6f71a", borderLeft: `4px solid ${T.accent}` }), L.onBot),
    row(el("div", { width: 12, height: 12, borderRadius: 9999, backgroundColor: T.spark }), L.topAcs),
  );
  const cards = section(
    L.cards,
    row(word("SCORE"), L.score),
    row(word("👑 TOP", T.halo1), L.top),
    row(word("😐 MID", T.accent), L.mid),
    row(word("💀 BOTTOM", T.danger), L.bottom),
    row(chip("Healing Orb ×9"), L.signature),
    row(chip("Resurrection ×0", T.danger), L.ultimate),
    row(chip("Ace ×1", T.halo1), L.aces),
    row(chip(L.afkChip, T.danger), L.afk),
    row(word(L.moneyLabel, T.inkMuted), L.money),
    row(word(L.gunsLabel, T.inkMuted), L.guns),
  );
  const buttons = el("div", { gap: 28, flexWrap: "wrap" }, ...[L.praiseBlame, L.coach, L.verdict].map((t) => el("div", { ...sans, fontSize: 17, color: T.inkMuted }, t)));
  return el(
    "div",
    {
      width: inner,
      flexDirection: "column",
      gap: 22,
      padding: PAD,
      backgroundImage: [`radial-gradient(circle at 8% 0%, ${T.halo1}44 0%, transparent 36%)`, `radial-gradient(circle at 34% 4%, ${T.halo2}33 0%, transparent 32%)`, `radial-gradient(circle at 100% 100%, ${T.spark}1f 0%, transparent 38%)`].join(", "),
    },
    el("div", { flexDirection: "column", gap: 4 }, overline("daily-drip", T.ink), el("div", { fontFamily: "Bricolage", fontWeight: 800, fontSize: 46, color: T.ink, letterSpacing: -1 }, L.title)),
    el("div", { gap: 24, alignItems: "flex-start" }, table, cards),
    buttons,
  );
}

let legendPng: Promise<Uint8Array> | null = null;

/** The legend card, drawn once per process (it never changes). */
export function renderLegendCard(): Promise<Uint8Array> {
  legendPng ??= (async () => {
    const [loadedFonts] = await Promise.all([fonts(), wasm()]);
    const svg0 = await satori(legendTree() as never, { width: LEGEND_WIDTH, fonts: loadedFonts, loadAdditionalAsset: loadGlyphs() as never });
    const height = Number(svg0.match(/height="(\d+(?:\.\d+)?)"/)?.[1] ?? 900);
    return new Resvg(compose(svg0, LEGEND_WIDTH, height, null), { background: T.ground }).render().asPng();
  })().catch((err: unknown) => {
    legendPng = null;
    throw err;
  });
  return legendPng;
}

// ---------- the wishlist card ----------

/** One skin on the wishlist card. */
export interface WishTile {
  name: string;
  weapon: string;
  icon: string | null;
  inShop: boolean;
}

/** A skin line (collection) on the wishlist card, with its rarity. */
export interface WishGroup {
  line: string;
  rarity: string | null;
  /** "rrggbb". */
  color: string | null;
  tiles: WishTile[];
  /** Skins the entries matched beyond the tiles shown. */
  more: number;
}

const RARITY_ORDER = ["Ultra", "Exclusive", "Premium", "Deluxe", "Select"];
const MAX_TILES = 30;
const TILES_PER_ENTRY = 8;

/**
 * The wishlist as skin lines and rarities: each entry is a store skin's exact name (one skin) or
 * part of a name (every store skin with it, up to 8 shown). Grouped by skin line, the rarest first;
 * entries no store skin matches yet are returned apart. Pure, for tests.
 */
export function wishlistGroups(entries: string[], catalog: Catalog | null, todaysNames: string[]): { groups: WishGroup[]; unmatched: string[] } {
  const store = Object.values(catalog?.skins ?? {}).filter((s) => s.level === 1 && s.tier);
  const inShop = new Set(todaysNames.map((n) => n.toLowerCase()));
  const byLine = new Map<string, WishGroup>();
  const seen = new Set<string>();
  const unmatched: string[] = [];
  let shown = 0;
  for (const entry of entries) {
    const q = entry.toLowerCase();
    const exact = store.filter((s) => s.name.toLowerCase() === q);
    const matches = (exact.length ? exact : store.filter((s) => s.name.toLowerCase().includes(q))).sort((a, b) => a.name.localeCompare(b.name));
    if (matches.length === 0) {
      unmatched.push(entry);
      continue;
    }
    matches.forEach((s, i) => {
      if (seen.has(s.name)) return;
      seen.add(s.name);
      const tier = s.tier ? catalog?.tiers[s.tier] : undefined;
      // Skin line + rarity: a line's knife is often rarer than its guns.
      const line = s.collection ?? s.name;
      const key = `${line}|${tier?.name ?? ""}`;
      const group = byLine.get(key) ?? { line, rarity: tier?.name ?? null, color: tier?.color ?? null, tiles: [], more: 0 };
      byLine.set(key, group);
      if (i < TILES_PER_ENTRY && shown < MAX_TILES) {
        group.tiles.push({ name: s.name, weapon: s.weapon, icon: s.icon, inShop: inShop.has(s.name.toLowerCase()) });
        shown++;
      } else group.more++;
    });
  }
  const rank = (r: string | null) => {
    const i = r ? RARITY_ORDER.findIndex((x) => r.toLowerCase().startsWith(x.toLowerCase())) : -1;
    return i < 0 ? RARITY_ORDER.length : i;
  };
  const groups = [...byLine.values()].sort((a, b) => rank(a.rarity) - rank(b.rarity) || a.line.localeCompare(b.line));
  return { groups, unmatched };
}

const WISH_WIDTH = 1200;

export function wishlistTree(groups: WishGroup[], unmatched: string[], images: Record<string, string>, count: number, max: number): Node {
  const inner = WISH_WIDTH - 2 * PAD;
  const tileWidth = (inner - 2 * 16) / 3 - 2 * 14 - 2;
  const tile = (t: WishTile) =>
    el(
      "div",
      {
        width: tileWidth,
        flexDirection: "column",
        gap: 6,
        padding: 14,
        borderRadius: 20,
        backgroundColor: t.inShop ? undefined : T.glassFill,
        backgroundImage: t.inShop ? `linear-gradient(160deg, ${T.halo1}33, ${T.halo2}1f 50%, ${T.glassFillStrong} 90%)` : undefined,
        border: `1px solid ${t.inShop ? `${T.halo1}88` : T.glassEdge}`,
        boxShadow: t.inShop ? T.haloGlow : "none",
      },
      el("div", { height: 92, alignItems: "center", justifyContent: "center" },
        t.icon && images[t.icon] ? img(images[t.icon] as string, { maxWidth: tileWidth, maxHeight: 92, objectFit: "contain" }) : el("div", { ...sans, fontSize: 15, color: T.lineStrong }, "—"),
      ),
      el("div", { ...sans, fontSize: 17, fontWeight: 600, color: T.ink }, t.name),
      el("div", { justifyContent: "space-between", alignItems: "center" },
        el("div", { ...sans, fontSize: 14, color: T.inkMuted }, t.weapon),
        t.inShop ? el("div", { ...mono, fontSize: 12, fontWeight: 600, letterSpacing: 1.5, textTransform: "uppercase", color: T.halo1 }, S().wishInShop) : null,
      ),
    );
  const group = (g: WishGroup) => {
    const color = g.color ? `#${g.color}` : T.accent;
    return el(
      "div",
      { flexDirection: "column", gap: 12 },
      el("div", { alignItems: "center", gap: 12 },
        el("div", { width: 5, height: 26, borderRadius: 3, backgroundColor: color }),
        el("div", { fontFamily: "Bricolage", fontWeight: 800, fontSize: 28, color: T.ink, letterSpacing: -0.5 }, g.line),
        g.rarity ? el("div", { ...mono, fontSize: 13, fontWeight: 600, letterSpacing: 1.5, textTransform: "uppercase", color, padding: "3px 10px", borderRadius: 9999, border: `1px solid ${color}66` }, g.rarity) : null,
        g.more ? el("div", { ...sans, fontSize: 15, color: T.inkMuted }, fill(S().wishMore, { n: g.more })) : null,
      ),
      el("div", { gap: 16, flexWrap: "wrap" }, ...g.tiles.map(tile)),
    );
  };
  return el(
    "div",
    {
      width: inner,
      flexDirection: "column",
      gap: 26,
      padding: PAD,
      backgroundImage: [`radial-gradient(circle at 8% 0%, ${T.halo1}44 0%, transparent 34%)`, `radial-gradient(circle at 30% 4%, ${T.halo2}33 0%, transparent 30%)`, `radial-gradient(circle at 100% 100%, ${T.spark}1a 0%, transparent 36%)`].join(", "),
    },
    el("div", { alignItems: "baseline", gap: 16 },
      el("div", { fontFamily: "Bricolage", fontWeight: 800, fontSize: 44, color: T.ink, letterSpacing: -1 }, S().wishCardTitle),
      el("div", { ...mono, fontSize: 18, color: T.inkMuted }, `${count}/${max}`),
    ),
    ...groups.map(group),
    unmatched.length
      ? el("div", { flexDirection: "column", gap: 8 },
          overline(S().wishUnmatched, T.inkMuted),
          el("div", { gap: 10, flexWrap: "wrap" }, ...unmatched.map((u) => el("div", { ...sans, fontSize: 16, color: T.ink, padding: "4px 12px", borderRadius: 9999, backgroundColor: T.glassFill, border: `1px solid ${T.glassEdge}` }, u))),
        )
      : null,
  );
}

/** The wishlist as a picture: skin lines by rarity, each skin with its image; today's shop hits glow. Null when empty. */
export async function renderWishlistCard(entries: string[], catalog: Catalog | null, todaysNames: string[], max: number, fetchFn: typeof fetch = fetch): Promise<Uint8Array | null> {
  if (entries.length === 0) return null;
  const { groups, unmatched } = wishlistGroups(entries, catalog, todaysNames);
  const urls = [...new Set(groups.flatMap((g) => g.tiles.flatMap((t) => (t.icon ? [t.icon] : []))))];
  const images: Record<string, string> = {};
  const queue = [...urls];
  const worker = async () => {
    for (let url = queue.shift(); url; url = queue.shift()) {
      const data = await fetchImage(url, fetchFn);
      if (data) images[url] = data;
    }
  };
  await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
  const [loadedFonts] = await Promise.all([fonts(), wasm()]);
  const svg0 = await satori(wishlistTree(groups, unmatched, images, entries.length, max) as never, { width: WISH_WIDTH, fonts: loadedFonts, loadAdditionalAsset: loadGlyphs() as never });
  const height = Number(svg0.match(/height="(\d+(?:\.\d+)?)"/)?.[1] ?? 600);
  return new Resvg(compose(svg0, WISH_WIDTH, height, null), { background: T.ground }).render().asPng();
}
