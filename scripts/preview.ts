// Local preview of the web app (src/web.ts, web/): the real skin catalog and pictures, with a fake
// wishlist, shops, night market, owned skins, match history and settings. Dev only; never deployed.
//
//   bun scripts/preview.ts        then open http://localhost:8765/#l.preview
//
// Any session is accepted here, so restarting never locks you out. Skin colours are worked out once
// and kept in data/preview-palettes.json (gitignored), so later starts are instant.

import { randomBytes } from "node:crypto";
import { buildCatalogEntries, buildNames } from "../src/catalog.ts";
import { serveHttp } from "../src/http.ts";
import { createPalettes } from "../src/palette.ts";
import { createWeb, makeToken, webKey, webSkins } from "../src/web.ts";
import { makeFlick } from "../src/flick.ts";
import { helpPage } from "../src/help.ts";

const PORT = Number(process.env.PREVIEW_PORT ?? 8765);
const get = async (path: string) => ((await (await fetch(`https://valorant-api.com/v1/${path}`)).json()) as { data: unknown }).data;
const [weapons, tiers, themes, mapList, agentList, ranks] = await Promise.all([get("weapons"), get("contenttiers"), get("themes"), get("maps"), get("agents?isPlayableCharacter=true"), get("competitivetiers")]);
// The names (agents, maps, ranks) as the bot's catalog has them, so the agents page has its roster.
const catalog = { ...(buildCatalogEntries(weapons as never, tiers as never, themes as never) as object), names: buildNames(mapList, agentList, ranks, weapons) } as never;
const palettes = createPalettes("data/preview-palettes.json");

let wishlist = ["Prime Vandal", "Reaver Knife", "Glitchpop Odin", "kuronami", "Elderflame Vandal", "Ion Sheriff", "RGX 11z Pro Classic", "Oni Phantom", "Champions 2025 Vandal"];
const shop = { currentSnapshot: () => null, runShop: async () => { throw new Error("preview"); }, getWishlist: () => wishlist, setWishlist: async (e: string[]) => void (wishlist = e) };
const offer = (name: string) => ({ levelUuid: name, name, iconUrl: null, vp: 1775, tier: null });
const nextReset = () => new Date(Math.ceil(Date.now() / 86_400_000) * 86_400_000).toISOString();
const snapshot = (names = ["Prime Vandal", "Reaver Operator", "Glitchpop Odin", "Sovereign Ghost"]) => ({
  fetchedAt: "", expiresAt: nextReset(), hash: "", offers: names.map(offer),
  night: { expiresAt: new Date(Date.now() + 5 * 86_400_000).toISOString(), offers: ["Oni Phantom", "Elderflame Frenzy", "Ion Sheriff", "Reaver Knife", "RGX 11z Pro Vandal", "Prime Spectre"].map((n, i) => ({ ...offer(n), discountedVp: 900 + i * 111, percent: 20 + i * 7 })) },
  owned: ["Reaver Vandal", "Reaver Sheriff", "Reaver Ghost", "Reaver Operator", "Prime Classic", "Prime Guardian", "Elderflame Frenzy", "Ion Phantom", "Ion Marshal", "Glitchpop Frenzy", "Oni Shorty", "Oni Phantom", "Champions 2025 Vandal", "Champions 2025 Butterfly Knife"],
});
const friends = [["123456789012345678", "you#0001"], ["2", "Friend A#0002"], ["3", "Friend B#0003"], ["4", "Friend C#0004"]] as const;
const friendShops = [["Prime Vandal", "Reaver Operator", "Glitchpop Odin", "Sovereign Ghost"], ["Ion Sheriff", "Elderflame Judge", "Oni Bulldog", "Prime Spectre"], ["Reaver Karambit", "Glitchpop Classic", "RGX 11z Pro Firefly", "Ion Operator"], ["Champions 2025 Vandal", "Oni Phantom", "Prime Axe", "Elderflame Frenzy"]];
const agents = ["Jett", "Omen", "Sova", "Killjoy", "Raze", "Sage"];
const maps = ["Ascent", "Bind", "Haven", "Lotus", "Sunset", "Split"];
// Synthetic match history, for the stats page.
const matches = friends.flatMap(([, riotName], f) =>
  Array.from({ length: 22 - f * 3 }, (_, i) => {
    const acs = Math.round(150 + 90 * Math.sin(i / 2 + f) + f * 15 + (i % 3) * 20);
    return { matchId: `m${i}`, at: new Date(Date.now() - (30 - i) * 86_400_000).toISOString(), queue: "competitive", map: maps[(i + f) % 6] as string, puuid: `p${f}`, riotName, agent: agents[(i * (f + 1)) % 6] as string, result: (i + f) % 3 === 0 ? "loss" : "win", kills: 12 + (acs % 13), deaths: 14, assists: 5, acs, adr: Math.round(acs * 0.65), hs: 18 + (i % 9), rounds: 22 };
  }),
);
let recap: { enabled: boolean; trigger: string; tier: string } | null = { enabled: true, trigger: "presence", tier: "linked" };

const key = webKey(randomBytes(32).toString("base64"));
const web = createWeb({
  baseUrl: `http://localhost:${PORT}`,
  key,
  catalog: () => catalog,
  shopFor: () => shop as never,
  // Fake mastery for a few agents (Riot's Act and lifetime levels), one at each accent step.
  snapshotOf: () => {
    const ids = Object.entries((catalog as { names: { agents: Record<string, string> } }).names.agents);
    const id = (name: string) => ids.find(([, n]) => n === name)?.[0] ?? "";
    const mastery = { [id("Omen")]: { act: 12, prevAct: 10, life: 31 }, [id("Jett")]: { act: 8, prevAct: 6, life: 19 }, [id("Sova")]: { act: 5, prevAct: null, life: 9 }, [id("Killjoy")]: { act: 2, prevAct: 4, life: 6 }, [id("Raze")]: { act: null, prevAct: 3, life: 4 } };
    return { ...(snapshot() as object), mastery } as never;
  },
  shops: () => friends.map(([userId, name], i) => ({ userId, name, snapshot: snapshot(friendShops[i]) })) as never,
  matches: async () => matches as never,
  // "you" are the first player in the fake match log, so the agents page has your numbers.
  puuidOf: () => "p0",
  flick: makeFlick(() => "Kang"),
  help: () => helpPage({ linking: true, recaps: true, shopChannelId: "1", recapChannelId: "2" }, { isOwner: true, now: Date.now() }, (id) => (id === "1" ? "daily-shop" : "match-recaps")),
  settings: {
    get: () => ({ recap, recapsOn: true, dead: false }),
    act: async (_user, action) => {
      if (action === "leave") recap = null;
      else if (action === "on") recap = { ...(recap ?? { trigger: "presence", tier: "linked" }), enabled: true };
      else if (action === "off") recap = { ...(recap ?? { trigger: "presence", tier: "linked" }), enabled: false };
      else if (recap) recap.trigger = action;
      return "Done (preview)";
    },
  },
  palette: palettes.get,
  paletteVersion: palettes.version,
  webDir: "web",
  fontDir: "fonts",
});

const session = () => makeToken(key, "s", friends[0][0], Date.now() + 3_600_000);
serveHttp(PORT, (req) => {
  const path = new URL(req.url).pathname;
  if (path === "/api/session") return Promise.resolve(Response.json({ session: session() }));
  if (path.startsWith("/api/")) {
    const headers = new Headers(req.headers);
    headers.set("authorization", `Bearer ${session()}`);
    return web.handle(new Request(req.url, { method: req.method, headers, body: req.method === "GET" ? undefined : req.body, duplex: "half" } as RequestInit));
  }
  return web.handle(req);
});
console.log(`preview: http://localhost:${PORT}/#l.preview`);
void palettes.fill(webSkins(catalog).flatMap((s) => (s.i ? [s.i] : [])));
