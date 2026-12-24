// The replay (▶ under a recap): one person's match as a short GIF. Round by round their kills and
// deaths land on the minimap, the K/D counts up, and the line of kills minus deaths grows. The
// labels are big because chats show a picture at half its size or less.

import { Resvg } from "@resvg/resvg-wasm";
import type { Minimap } from "../catalog.ts";
import type { PlayerEvents, Point } from "../events.ts";
import { fill, S } from "../strings.ts";
import { MINIMAP_FIT, onMinimap } from "./deathMap.ts";
import { createGif, paletteOf } from "./gif.ts";
import { fonts, T, wasm } from "./recapCard.ts";

export const REPLAY_FILE = "replay.gif";
export const REPLAY_SIZE = { width: 960, height: 540 };
const { width: W, height: H } = REPLAY_SIZE;
const MAP = 500;
const LEFT = 556;
const RIGHT = 932;
/** A round's frames: its marks land and settle. */
const STEPS = [{ glow: 1, ms: 130 }, { glow: 0.5, ms: 130 }, { glow: 0, ms: 180 }] as const;
const LAST_MS = 4000;

export interface ReplayInput {
  /** The map's and the agent's name. */
  map: string;
  agent: string;
  mine: Pick<PlayerEvents, "deaths" | "kills" | "rounds" | "results">;
  minimap: Minimap | null;
  /** The minimap as a data URI; null leaves the panel bare. */
  image: string | null;
}

/** The counts after each round, from the first. Kills are of enemies only, as on the scoreboard. */
export function countsOf(mine: ReplayInput["mine"]): { kills: number; deaths: number; won: number; lost: number }[] {
  const kills = mine.kills.filter((k) => k.by === "enemy");
  return mine.results.map((_, i) => ({
    kills: kills.filter((k) => k.round <= i + 1).length,
    deaths: mine.deaths.filter((d) => d.round <= i + 1).length,
    won: mine.results.slice(0, i + 1).filter((r) => r === "won").length,
    lost: mine.results.slice(0, i + 1).filter((r) => r === "lost").length,
  }));
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const text = (x: number, y: number, size: number, color: string, s: string | number, anchor = "start", weight = 500) =>
  `<text x="${x}" y="${y}" font-size="${size}" font-family="Geist" font-weight="${weight}" fill="${color}" text-anchor="${anchor}">${esc(String(s))}</text>`;
const svg = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${body}</svg>`;

/** What stays the same through the whole film: the map and the labels. Drawn once, since the map picture is the slow part. */
export function stillSvg(input: ReplayInput): string {
  return svg(
    [
      `<rect width="${W}" height="${H}" fill="${T.ground}"/><rect x="20" y="20" width="${MAP}" height="${MAP}" rx="18" fill="${T.groundSunken}"/>`,
      input.image ? `<image href="${input.image}" x="20" y="20" width="${MAP}" height="${MAP}" opacity="0.55"/>` : "",
      text(LEFT, 52, 26, T.ink, `${input.map} · ${input.agent}`, "start", 600),
      text(LEFT + 108, 178, 60, T.line, "/", "middle"),
      text(LEFT + 94, 214, 23, T.success, S().replayKills, "end"),
      text(LEFT + 124, 214, 23, T.danger, S().replayDeaths),
      text(RIGHT, 214, 23, T.inkMuted, S().replayScore, "end"),
      text(LEFT, 274, 23, T.inkMuted, S().replayLead),
    ].join(""),
  );
}

/** What changes: after round `i` (from 0), with this round's marks glowing. */
export function movingSvg(input: ReplayInput, i: number, glow: number): string {
  const { mine, minimap } = input;
  const counts = countsOf(mine);
  const now = counts[i] as (typeof counts)[number];
  const out: string[] = [];

  const place = (p: Point) => (minimap ? (onMinimap(minimap, p).map((n) => Math.round((20 + (n * MAP) / MINIMAP_FIT.width) * 10) / 10) as Point) : null);
  const mark = (at: Point, round: number, kind: "kill" | "death") => {
    const p = round <= i + 1 ? place(at) : null;
    if (!p) return;
    const [x, y] = p;
    const fresh = round === i + 1;
    const r = fresh ? 8 : 5.5;
    const color = kind === "kill" ? T.success : T.danger;
    if (fresh && glow > 0) out.push(`<circle cx="${x}" cy="${y}" r="${14 + 10 * glow}" fill="${color}" opacity="${0.35 * glow}"/>`);
    // Another shape as well as another colour.
    out.push(kind === "kill" ? `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}" opacity="${fresh ? 1 : 0.7}"/>` : `<path d="M${x - r} ${y - r}L${x + r} ${y + r}M${x + r} ${y - r}L${x - r} ${y + r}" stroke="${color}" stroke-width="4" stroke-linecap="round" opacity="${fresh ? 1 : 0.7}"/>`);
  };
  for (const k of mine.kills) if (k.by === "enemy") mark(k.at, k.round, "kill");
  for (const d of mine.deaths) mark(d.at, d.round, "death");

  const side = mine.rounds.find((r) => r.round === i + 1)?.side;
  out.push(
    text(LEFT, 88, 23, T.inkMuted, [fill(S().replayRound, { n: i + 1 }), side ? (side === "attack" ? S().sideAttack : S().sideDefence) : ""].filter(Boolean).join(" · ")),
    text(LEFT + 94, 180, 78, T.success, now.kills, "end", 600),
    text(LEFT + 124, 180, 78, T.danger, now.deaths, "start", 600),
    text(RIGHT, 180, 46, T.ink, `${now.won}–${now.lost}`, "end", 600),
  );

  // Kills minus deaths, on a scale fixed for the whole match, so the line never jumps.
  const lead = counts.map((c) => c.kills - c.deaths);
  const high = Math.max(2, ...lead);
  const low = Math.min(-2, ...lead);
  const x = (n: number) => LEFT + (n / counts.length) * (RIGHT - LEFT);
  const y = (v: number) => Math.round((440 - ((v - low) / (high - low)) * 124) * 10) / 10;
  const points = [[LEFT, y(0)], ...lead.slice(0, i + 1).map((v, n) => [x(n + 1), y(v)])];
  const [ex, ey] = points.at(-1) as [number, number];
  const value = lead[i] as number;
  out.push(
    `<line x1="${LEFT}" x2="${RIGHT}" y1="${y(0)}" y2="${y(0)}" stroke="${T.line}" stroke-width="2" stroke-dasharray="4 6"/>`,
    `<polyline points="${points.map((p) => p.join(",")).join(" ")}" fill="none" stroke="${T.halo1}" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/>`,
    `<circle cx="${ex}" cy="${ey}" r="8" fill="${T.halo1}"/>`,
    text(Math.max(LEFT + 20, Math.min(ex, RIGHT - 22)), ey - 18, 26, T.ink, value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0", "middle", 600),
  );

  // Every round: won taller, lost shorter, so the colours aren't alone in telling.
  const w = (RIGHT - LEFT) / counts.length;
  mine.results.forEach((r, n) => {
    const past = n <= i;
    const tall = past && r === "won" ? 38 : past && r === "lost" ? 20 : 8;
    out.push(`<rect x="${(LEFT + n * w + 1.5).toFixed(1)}" y="${510 - tall}" width="${(w - 3).toFixed(1)}" height="${tall}" rx="3" fill="${past && r === "won" ? T.success : past && r === "lost" ? T.danger : T.line}"/>`);
  });
  return svg(out.join(""));
}

/** Draws the film. Other work gets a turn between frames, so nobody's button waits for it. */
export async function renderReplay(input: ReplayInput): Promise<Uint8Array> {
  if (input.mine.results.length === 0) throw new Error("a replay needs rounds");
  const [loaded] = await Promise.all([fonts(), wasm()]);
  const options = { font: { fontBuffers: loaded.filter((f) => f.name === "Geist" && f.weight !== 400).map((f) => new Uint8Array(f.data)), defaultFontFamily: "Geist" } };
  const draw = (s: string) => {
    const r = new Resvg(s, options);
    const picture = r.render();
    const { pixels } = picture;
    picture.free();
    r.free();
    return pixels;
  };
  const still = draw(stillSvg(input));
  const film = (i: number, glow: number) => {
    const over = draw(movingSvg(input, i, glow)); // colours already multiplied by their alpha
    for (let p = 0; p < over.length; p += 4) {
      const rest = 255 - (over[p + 3] as number);
      if (rest === 0) continue;
      for (let c = 0; c < 3; c++) over[p + c] = (over[p + c] as number) + ((still[p + c] as number) * rest) / 255;
    }
    return over;
  };
  const last = input.mine.results.length - 1;
  const gif = createGif(W, H, paletteOf([film(0, 1), film(last >> 1, 1), film(last, 0.5), film(last, 0)]));
  for (let i = 0; i <= last; i++)
    for (const { glow, ms } of STEPS) {
      gif.frame(film(i, glow), i === last && glow === 0 ? LAST_MS : ms);
      await new Promise((resolve) => setImmediate(resolve));
    }
  return gif.end();
}
