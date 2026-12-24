import { expect, test } from "bun:test";
import { createWeb, LINK_TTL_MS, makeToken, readToken, SESSION_TTL_MS, webKey, webSkins } from "../src/web.ts";

const KEY = webKey(Buffer.alloc(32, 7).toString("base64"));
const USER = "123456789012345678";
const skin = (name: string, weapon: string, line: string, tier: string, level = 1) => ({ name, weapon, icon: `https://media.valorant-api.com/weaponskinlevels/${"a".repeat(8)}-0000-0000-0000-${"b".repeat(12)}/displayicon.png`, tier, collection: line, video: null, level, levelItem: null, levelVideo: null });
const catalog = {
  skins: { a: skin("Reaver Vandal", "Vandal", "Reaver", "p"), b: skin("Reaver Vandal", "Vandal", "Reaver", "p", 2), c: skin("Prime Classic", "Classic", "Prime", "p") },
  tiers: { p: { name: "Premium", color: "d1548d" } },
} as never;

function setup(now = 1_800_000_000_000, rows: unknown[] = []) {
  let wishlist: string[] = [];
  const shop = { currentSnapshot: () => null, runShop: async () => { throw new Error("no"); }, getWishlist: () => wishlist, setWishlist: async (e: string[]) => void (wishlist = e) };
  const snap = { fetchedAt: "", expiresAt: "2030-01-01T00:00:00.000Z", hash: "", offers: [{ levelUuid: "c", name: "Prime Classic", iconUrl: null, vp: 875, tier: null }], owned: ["Reaver Knife"] };
  const web = createWeb({
    baseUrl: "https://drip.example.com", key: KEY, catalog: () => catalog, shopFor: (id) => (id === USER ? shop : null), snapshotOf: () => snap, webDir: "web", fontDir: "fonts", now: () => now,
    shops: () => [{ userId: USER, name: "tester#0001", snapshot: snap }],
    matches: async () => rows as never,
    settings: { get: () => ({ recap: null, recapsOn: true, dead: false }), act: async () => "ok" },
  });
  const call = (path: string, init: RequestInit = {}) => web.handle(new Request(`https://drip.example.com${path}`, init));
  return { web, call, wishlist: () => wishlist };
}

test("tokens: signed, kind-bound, expiring; a changed byte fails", () => {
  const t = makeToken(KEY, "s", USER, 2_000_000_000_000);
  expect(readToken(KEY, "s", t, 1_900_000_000_000)?.userId).toBe(USER);
  expect(readToken(KEY, "l", t, 1_900_000_000_000)).toBeNull();
  expect(readToken(KEY, "s", t, 2_000_000_000_001)).toBeNull();
  const forged = t.replace(USER, "123456789012345679");
  expect(readToken(KEY, "s", forged, 1_900_000_000_000)).toBeNull();
  expect(readToken(webKey(Buffer.alloc(32, 8).toString("base64")), "s", t, 1_900_000_000_000)).toBeNull();
});

test("a link is traded once for a session; the session works the API; the link after # is the only way in", async () => {
  const x = setup();
  const link = decodeURIComponent(new URL(x.web.linkFor(USER)).hash.slice(1));
  expect((await x.call("/api/wishlist")).status).toBe(401);
  const first = await x.call("/api/session", { method: "POST", body: JSON.stringify({ link }) });
  const { session } = (await first.json()) as { session: string };
  expect(readToken(KEY, "s", session, 1_800_000_000_000)?.expires).toBe(1_800_000_000_000 + SESSION_TTL_MS);
  expect((await x.call("/api/session", { method: "POST", body: JSON.stringify({ link }) })).status).toBe(401);
  const auth = { authorization: `Bearer ${session}` };
  const add = await x.call("/api/wishlist", { method: "POST", headers: auth, body: JSON.stringify({ add: "Reaver Vandal" }) });
  expect(((await add.json()) as { entries: string[]; today: string[] })).toMatchObject({ entries: ["Reaver Vandal"], today: ["Prime Classic"], offers: [{ name: "Prime Classic", vp: 875 }], owned: ["Reaver Knife"] });
  expect(await (await x.call("/api/shops", { headers: auth })).json()).toEqual([{ name: "tester", self: true, expiresAt: "2030-01-01T00:00:00.000Z", offers: [{ name: "Prime Classic", vp: 875 }] }]);
  expect((await x.call("/api/settings", { method: "POST", headers: auth, body: JSON.stringify({ action: "rm -rf" }) })).status).toBe(400);
  // Agents: no names in this catalog, so no agents; the shape is there.
  expect(await (await x.call("/api/agents", { headers: auth })).json()).toEqual({ agents: [], top: null, ownedKnown: false });
  expect(x.wishlist()).toEqual(["Reaver Vandal"]);
  const version = ((await (await x.call("/api/wishlist", { headers: auth })).json()) as { skins: string }).skins;
  const listRes = await x.call(`/api/skins?v=${version}`, { headers: auth });
  expect(listRes.headers.get("cache-control")).toContain("immutable");
  expect((await x.call("/api/skins?v=old", { headers: auth })).headers.get("cache-control")).toBe("no-cache");
  const skins = (await listRes.json()) as { n: string; l: string; r: string }[];
  expect(skins.map((s) => `${s.n}|${s.l}|${s.r}`)).toEqual(["Prime Classic|Prime|Premium", "Reaver Vandal|Reaver|Premium"]);
  const page = await x.call("/");
  expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  // The script is loaded under a fingerprint of its contents, so no cache pairs a new page with an old script.
  expect(await page.text()).toMatch(/src="\/app\.js\?v=[0-9a-f]{12}"/);
});

test("an expired link is refused; someone who isn't linked gets the not-linked answer", async () => {
  const x = setup();
  const late = setup(1_800_000_000_000 + LINK_TTL_MS + 1);
  const link = decodeURIComponent(new URL(x.web.linkFor(USER)).hash.slice(1));
  expect((await late.call("/api/session", { method: "POST", body: JSON.stringify({ link }) })).status).toBe(401);
  const stranger = makeToken(KEY, "s", "999999999999999999", 1_900_000_000_000);
  expect((await x.call("/api/wishlist", { headers: { authorization: `Bearer ${stranger}` } })).status).toBe(403);
});

test("web skins: one per name (the level the shop sells), with line, rarity and picture", () => {
  expect(webSkins(catalog).map((s) => [s.n, s.w, s.i?.startsWith("https://media.valorant-api.com/")])).toEqual([["Prime Classic", "Classic", true], ["Reaver Vandal", "Vandal", true]]);
});

test("the stage: a skin's levels and preview videos (Riot's CDN only), and who has it today", async () => {
  const { skinDetail } = await import("../src/web.ts");
  const lvl = (level: number, video: string | null, levelVideo: string | null, levelItem: string | null) => ({ name: "Reaver Vandal", weapon: "Vandal", icon: null, tier: "p", collection: "Reaver", video, level, levelItem, levelVideo });
  const cat = { skins: { a: lvl(1, "https://valorant.dyn.riotcdn.net/x/full.mp4", null, null), b: lvl(2, "https://valorant.dyn.riotcdn.net/x/full.mp4", "https://evil.example/x.mp4", "VFX") }, tiers: {} } as never;
  expect(skinDetail(cat, "reaver vandal")).toEqual({ name: "Reaver Vandal", video: "https://valorant.dyn.riotcdn.net/x/full.mp4", levels: [{ level: 1, item: null, video: null }, { level: 2, item: "VFX", video: null }] });
  expect(skinDetail(cat, "nope")).toBeNull();
});

test("a picture's palette: its strongest saturated hues, strongest first; grey and transparent pixels don't count", async () => {
  const { paletteFrom } = await import("../src/palette.ts");
  const px = new Uint8Array(4 * 100);
  for (let i = 0; i < 100; i++) {
    const [r, g, b, a] = i < 60 ? [230, 40, 200, 255] : i < 90 ? [40, 200, 210, 255] : i < 95 ? [128, 128, 128, 255] : [255, 0, 0, 0];
    px.set([r, g, b, a], i * 4);
  }
  expect(paletteFrom(px)).toEqual(["e628c8", "28c8d2"]);
  // A silver skin has no saturated hue: it gets its own average, not nothing.
  const silver = new Uint8Array(4 * 10).fill(0);
  for (let i = 0; i < 10; i++) silver.set([200, 204, 212, 255], i * 4);
  expect(paletteFrom(silver)).toEqual(["c8ccd4"]);
});

test("agents: a snapshot without the owned list is fetched again, at most every 30 minutes each", async () => {
  let now = 1_800_000_000_000;
  let snap: Record<string, unknown> = { fetchedAt: "", expiresAt: "2030-01-01T00:00:00.000Z", hash: "", offers: [] };
  let runs = 0;
  const shop = {
    currentSnapshot: () => null,
    runShop: async () => {
      runs++;
      if (runs === 1) throw new Error("Riot is down");
      snap = { ...snap, agents: ["a-uuid"] };
      return snap;
    },
    getWishlist: () => [],
    setWishlist: async () => {},
  };
  const web = createWeb({
    baseUrl: "https://drip.example.com", key: KEY, catalog: () => catalog, shopFor: () => shop as never, snapshotOf: () => snap as never, webDir: "web", fontDir: "fonts", now: () => now,
    shops: () => [], matches: async () => [], settings: { get: () => ({ recap: null, recapsOn: true, dead: false }), act: async () => "ok" },
  });
  const auth = { authorization: `Bearer ${makeToken(KEY, "s", USER, now + SESSION_TTL_MS)}` };
  const agents = async () => (await (await web.handle(new Request("https://drip.example.com/api/agents", { headers: auth }))).json()) as { ownedKnown: boolean };
  expect((await agents()).ownedKnown).toBe(false); // the fetch failed: still a guess
  expect((await agents()).ownedKnown).toBe(false); // and not tried again straight away
  expect(runs).toBe(1);
  now += 30 * 60_000;
  expect((await agents()).ownedKnown).toBe(true); // half an hour later it tries again, and gets it
  expect((await agents()).ownedKnown).toBe(true); // from the snapshot now: no more fetches
  expect(runs).toBe(2);
});

test("/api/stats: the page's fields only, never a Discord ID or what else the log holds", async () => {
  const x = setup(undefined, [{ matchId: "m", at: "2026-12-24T00:00:00.000Z", queue: "competitive", map: "Ascent", puuid: "p", riotName: "a#1", agent: "Jett", result: "win", kills: 1, deaths: 2, assists: 3, acs: 200, adr: 100, hs: 20, rounds: 20, v: 2, discordUserId: "424242", lobby: { acs: 200 }, rrAfter: 45 }]);
  const link = decodeURIComponent(new URL(x.web.linkFor(USER)).hash.slice(1));
  const { session } = (await (await x.call("/api/session", { method: "POST", body: JSON.stringify({ link }) })).json()) as { session: string };
  const text = await (await x.call("/api/stats", { headers: { authorization: `Bearer ${session}` } })).text();
  expect(text).toContain('"acs":200');
  expect(text).not.toMatch(/424242|discordUserId|lobby|rrAfter/);
});
