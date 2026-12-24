// The death map (/deaths): every place someone died on one map, on its minimap, attack and defence
// apart. A dot is a death; a cross is a silly peek (another shape, not only another colour); the spot
// they die in most is circled with its count, once there are enough deaths to say so.

import { Resvg } from "@resvg/resvg-wasm";
import satori from "satori";
import type { CatalogNames, Minimap } from "../catalog.ts";
import { type Death, type Point, repeatedSpot, SAME_SPOT, type Side } from "../events.ts";
import { fill, S } from "../strings.ts";
import { compose, el, type Fit, fetchImage, fonts, loadGlyphs, mono, sans, T, wasm } from "./recapCard.ts";

const PANEL = 640;
export const MINIMAP_FIT: Fit = { width: PANEL, height: PANEL };
export const DEATHS_FILE = "deaths.png";

export interface DeathMapInput {
  player: string;
  map: string;
  matches: number;
  /** Rounds played on this map, by side. */
  rounds: Record<Side, number>;
  deaths: Death[];
  /** One side only, or both beside each other. */
  side: Side | null;
  minimap: Minimap;
  /** The minimap as a data URI; null draws the dots on a bare panel. */
  image: string | null;
}

export const minimapOf = (names: CatalogNames | null, mapId: string): Minimap | null => names?.minimaps?.[mapId] ?? names?.minimaps?.[mapId.toLowerCase()] ?? null;
export const loadMinimap = (m: Minimap, fetchFn?: typeof fetch) => fetchImage(m.url, fetchFn, Date.now, MINIMAP_FIT);

/** A game position on the minimap, in panel pixels. The game's axes are swapped on it. */
export function onMinimap(m: Minimap, [x, y]: Point): Point {
  return [(y * m.xMultiplier + m.xAdd) * PANEL, (x * m.yMultiplier + m.yAdd) * PANEL];
}

/** One side's panel as an SVG: map, circle, dots, crosses. Coordinates only, so it needs no escaping. */
export function panelSvg(input: Pick<DeathMapInput, "minimap" | "image">, deaths: Death[]): string {
  const place = (p: Point) => onMinimap(input.minimap, p).map((n) => Math.round(n * 10) / 10) as Point;
  const spot = repeatedSpot(deaths);
  const marks = [...deaths]
    .sort((a, b) => Number(Boolean(a.silly)) - Number(Boolean(b.silly))) // crosses on top
    .map((d) => {
      const [x, y] = place(d.at);
      return d.silly
        ? `<path d="M${x - 8} ${y - 8}L${x + 8} ${y + 8}M${x + 8} ${y - 8}L${x - 8} ${y + 8}" stroke="${T.groundDeep}" stroke-width="8" stroke-linecap="round"/><path d="M${x - 8} ${y - 8}L${x + 8} ${y + 8}M${x + 8} ${y - 8}L${x - 8} ${y + 8}" stroke="${T.danger}" stroke-width="4" stroke-linecap="round"/>`
        : `<circle cx="${x}" cy="${y}" r="6" fill="${T.ink}" stroke="${T.groundDeep}" stroke-width="2"/>`;
    });
  let circle = "";
  if (spot) {
    const [x, y] = place(spot.at);
    const r = Math.max(26, SAME_SPOT * Math.abs(input.minimap.xMultiplier) * PANEL + 10);
    circle = `<circle cx="${x}" cy="${y}" r="${r}" fill="${T.halo1}" fill-opacity="0.12" stroke="${T.halo1}" stroke-width="3" stroke-dasharray="9 6"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${PANEL}" height="${PANEL}" viewBox="0 0 ${PANEL} ${PANEL}">${input.image ? `<image href="${input.image}" width="${PANEL}" height="${PANEL}" opacity="0.62"/>` : ""}${circle}${marks.join("")}</svg>`;
}

export async function renderDeathMap(input: DeathMapInput): Promise<Uint8Array> {
  const [loadedFonts] = await Promise.all([fonts(), wasm()]);
  const sides: Side[] = input.side ? [input.side] : ["attack", "defence"];
  const panels = sides.map((side) => {
    const deaths = input.deaths.filter((d) => d.side === side);
    const png = new Resvg(panelSvg(input, deaths)).render().asPng();
    const spot = repeatedSpot(deaths);
    const silly = deaths.filter((d) => d.silly).length;
    const facts = [fill(S().deathsCount, { n: deaths.length, rounds: input.rounds[side] }), silly ? fill(S().deathsSilly, { n: silly }) : null, spot ? fill(S().deathsSpot, { n: spot.count }) : null].filter((x) => x !== null);
    return el(
      "div",
      { flexDirection: "column", gap: 14, padding: 20, borderRadius: 26, backgroundColor: T.glassFillStrong, border: `1px solid ${T.glassEdge}` },
      el("div", { flexDirection: "column", gap: 6, width: PANEL },
        el("div", { ...mono, fontSize: 22, fontWeight: 600, letterSpacing: 3, textTransform: "uppercase", color: side === "attack" ? T.halo1 : T.accent }, side === "attack" ? S().sideAttack : S().sideDefence),
        el("div", { ...sans, fontSize: 19, color: T.inkMuted }, facts.join("  ·  ")),
      ),
      { type: "img", props: { src: `data:image/png;base64,${Buffer.from(png).toString("base64")}`, width: PANEL, height: PANEL, style: { width: PANEL, height: PANEL } } },
    );
  });
  const width = sides.length * (PANEL + 42) + (sides.length - 1) * 24 + 2 * 48;
  const key = (mark: ReturnType<typeof el>, text: string) => el("div", { alignItems: "center", gap: 10 }, mark, el("div", { ...sans, fontSize: 18, lineHeight: 1.35, maxWidth: width - 2 * 48 - 40, color: T.inkMuted }, text));
  const cross = `data:image/svg+xml;base64,${Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><path d="M3 3L17 17M17 3L3 17" stroke="${T.danger}" stroke-width="4" stroke-linecap="round"/></svg>`).toString("base64")}`;
  const tree = el(
    "div",
    { width, flexDirection: "column", gap: 24, padding: 48, backgroundImage: `radial-gradient(circle at 8% 0%, ${T.halo1}44 0%, transparent 36%), radial-gradient(circle at 100% 100%, ${T.danger}1c 0%, transparent 40%)` },
    el("div", { flexDirection: "column", gap: 4, width: width - 2 * 48 },
      el("div", { width: width - 2 * 48, fontFamily: "Bricolage", fontWeight: 800, fontSize: sides.length === 1 ? 38 : 46, lineHeight: 1.15, color: T.ink, letterSpacing: -1 }, fill(S().deathsTitle, { who: input.player.split("#")[0]?.slice(0, 20) ?? "", map: input.map })),
      el("div", { ...sans, fontSize: 20, color: T.inkMuted }, fill(S().deathsMatches, { n: input.matches })),
    ),
    el("div", { gap: 24 }, ...panels),
    el("div", { gap: 32, rowGap: 14, flexWrap: "wrap", width: width - 2 * 48 },
      key(el("div", { width: 14, height: 14, borderRadius: 9999, backgroundColor: T.ink }), S().keyDeath),
      key({ type: "img", props: { src: cross, width: 20, height: 20, style: { width: 20, height: 20 } } } as ReturnType<typeof el>, S().keySilly),
      key(el("div", { width: 18, height: 18, borderRadius: 9999, border: `2px dashed ${T.halo1}` }), S().keySpot),
    ),
  );
  const svg = await satori(tree as never, { width, fonts: loadedFonts, loadAdditionalAsset: loadGlyphs() as never });
  const height = Number(svg.match(/height="(\d+(?:\.\d+)?)"/)?.[1] ?? 900);
  return new Resvg(compose(svg, width, height, null), { background: T.ground }).render().asPng();
}
