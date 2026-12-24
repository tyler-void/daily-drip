import { expect, test } from "bun:test";
import type { CatalogNames } from "../src/catalog.ts";
import { mkdtemp, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cardTree, emojiCode, extras, fetchImage, forgetImages, IMAGE_RETRY_AFTER_MS, legendTree, loadArt, loadGlyphs, renderRecapCard, setArtDir, setLegendText, warmArt, wishlistGroups } from "../src/notify/recapCard.ts";

// Images stay in memory in these tests, unless one sets a folder of its own.
setArtDir("");
import type { MatchRecap, RecapPlayer } from "../src/recap.ts";

const JETT = "add6443a-41bd-e414-f6ad-e58d267f4e95";
const names: CatalogNames = {
  maps: { "/Game/Maps/Ascent/Ascent": "Ascent" },
  agents: { [JETT]: "Jett" },
  ranks: { "13": "Gold 2" },
  agentIcons: { [JETT]: "https://example.test/jett.png" },
  mapArt: { "/Game/Maps/Ascent/Ascent": "https://example.test/ascent.png" },
};
const player = (puuid: string, teamId: string, acs: number): RecapPlayer => ({
  puuid, riotName: null, teamId, partyId: null, agentId: JETT, tier: 13, kills: 20, deaths: 14, assists: 5, acs, hsPercent: 24, adr: 162,
});
const recap: MatchRecap = {
  matchId: "0fb7d8d3-1111-2222-3333-444444444444", mapId: "/Game/Maps/Ascent/Ascent", queue: "competitive",
  startedAt: "2026-11-24T15:00:00.000Z", lengthMinutes: 38, completed: true, rounds: 22,
  teams: [{ teamId: "Blue", won: true, roundsWon: 13 }, { teamId: "Red", won: false, roundsWon: 9 }],
  players: [player("me", "Blue", 268), player("b2", "Blue", 150), player("r1", "Red", 302), player("r2", "Red", 140)],
};
const text = (node: unknown): string => {
  if (typeof node === "string") return node;
  if (!node || typeof node !== "object") return "";
  const kids = (node as { props?: { children?: unknown } }).props?.children;
  return Array.isArray(kids) ? kids.map(text).join(" ") : text(kids);
};

test("the card shows the result, map, tracked player by their Riot name, both boards; never an ID fragment", () => {
  const all = text(cardTree({ recap, tracked: ["me"], rr: { me: { matchId: recap.matchId, earned: 21, after: 45, tierAfter: 13, tierBefore: 13 } }, names, riotNames: { me: "Tyler#0001" } }));
  for (const want of ["VICTORY", "13–9", "Ascent", "Tyler", "#0001", "+21 RR", "Gold 2 · 45", "Your team", "Enemy team", "TAKEN", "H/B/L %", "Legend", "FK·FD", "ACE"]) expect(all).toContain(want);
  expect(all).not.toContain("KAST");
  expect(all).not.toContain("b2");
});

test("art that can't be fetched is left out, not fatal", async () => {
  const fail = (async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
  expect(await loadArt(recap, names, fail)).toEqual({ map: null, agents: {} });
});

test("renders a PNG", async () => {
  const { png, svg } = await renderRecapCard({ recap, tracked: ["me"], rr: {}, names });
  expect([...png.slice(0, 4)]).toEqual([137, 80, 78, 71]);
  expect(svg).toContain("dd-grain");
}, 60_000);

test("emoji file names: code points, FE0F dropped unless the emoji joins", () => {
  expect(emojiCode("😈")).toBe("1f608");
  expect(emojiCode("❤️")).toBe("2764");
  expect(emojiCode("👩‍💻")).toBe("1f469-200d-1f4bb");
});

test("missing glyphs: Han tries every CJK family, each subset under its own name; failures give nothing", async () => {
  const asked: string[] = [];
  const fake = (async (url: string) => {
    if (url.startsWith("https://fonts.googleapis.com/")) {
      const family = new URL(url).searchParams.get("family")!;
      asked.push(family);
      return new Response(`src: url(https://fonts.gstatic.test/${encodeURIComponent(family)}) format('truetype');`);
    }
    return new Response(new Uint8Array([0, 1, 0, 0]));
  }) as unknown as typeof fetch;
  const fonts = await loadGlyphs(fake)("ja-JP|zh-CN|zh-TW|zh-HK", "月見草");
  expect(asked).toEqual(["Noto Sans JP", "Noto Sans SC", "Noto Sans TC", "Noto Sans KR"]);
  expect(Array.isArray(fonts) && fonts.map((f) => f.name)).toEqual(["Noto Sans JP 月見草", "Noto Sans SC 月見草", "Noto Sans TC 月見草", "Noto Sans KR 月見草"]);
  const down = (async () => { throw new Error("offline"); }) as unknown as typeof fetch;
  expect(await loadGlyphs(down)("th-TH", "ทดสอบ")).toEqual([]);
});

test("kill-scored modes say points, not rounds", () => {
  expect(text(cardTree({ recap: { ...recap, queue: "hurm" }, tracked: ["me"], rr: {}, names }))).toContain("13 points");
  expect(text(cardTree({ recap, tracked: ["me"], rr: {}, names }))).toContain("13 rounds");
});

test("every tracked player on one team fits the same layout, each with their RR", () => {
  const five = { ...recap, players: [...["me", "t2", "t3", "t4", "t5"].map((id, i) => player(id, "Blue", 300 - i * 10)), player("r1", "Red", 100)] };
  const rr = Object.fromEntries(["me", "t2", "t3", "t4", "t5"].map((id, i) => [id, { matchId: "x", earned: 10 + i, after: 50, tierAfter: 13, tierBefore: 13 }]));
  const all = text(cardTree({ recap: five, tracked: ["me", "t2", "t3", "t4", "t5"], rr, names }));
  for (const n of [10, 11, 12, 13, 14]) expect(all).toContain(`+${n} RR`);
});

test("blame and praise cards show the signature and ultimate by name, aces, AFK rounds and money", () => {
  const p: RecapPlayer = {
    ...player("me", "Blue", 268), aces: 1, afkRounds: 2,
    abilities: { grenade: 1, ability1: 2, ability2: 9, ultimate: 0 },
    economy: { avgSpent: 2617, avgLoadout: 2100, pistol: "ghost-uuid", eco: "Classic", buy: null, buyGuns: 6 },
  };
  const withAbilities: CatalogNames = { ...names, abilities: { [JETT]: { ability2: "Tailwind", ultimate: "Blade Storm" } }, weapons: { "ghost-uuid": "Ghost" } };
  const all = extras(p, withAbilities).map(text).join(" ");
  for (const want of ["Tailwind ×9", "Blade Storm ×0", "Ace ×1", "AFK 2 rounds", "Spends 2,617/round", "carries 2,100", "Pistol Ghost", "Eco Classic", "Buy mixed (6 guns)"]) expect(all).toContain(want);
  expect(extras(player("x", "Blue", 100), names)).toEqual([]);
});

test("the legend explains every column, mark, chip and label", () => {
  const all = text(legendTree());
  for (const want of ["K/D/A", "ACS", "ADR", "TAKEN", "H/B/L %", "FK·FD", "4K", "ACE", "RR", "People on the bot", "top ACS", "👑 TOP", "MID", "BOTTOM FRAG", "signature ability", "ultimate", "AFK", "Spends", "Pistol Eco Buy", "Coach me", "Appeal"]) expect(all).toContain(want);
});

test("the legend's words come from the owner's lines file when it has them; the rest stay English", () => {
  try {
    setLegendText({ title: "Wie man die Karten liest", kda: "Kills / Tode / Assists.", nonsense: 1, acs: "" });
    const all = text(legendTree());
    expect(all).toContain("Wie man die Karten liest");
    expect(all).toContain("Kills / Tode / Assists.");
    expect(all).toContain("Average combat score");
  } finally {
    setLegendText(null);
  }
  expect(text(legendTree())).toContain("How to read the cards");
});

test("a failed image is tried again: once at once, then after a few minutes, not never (nicky's blank Clove)", async () => {
  let calls = 0;
  let t = 0;
  let up = false;
  const flaky = (async () => (calls++, up ? new Response(new Uint8Array([1, 2]), { headers: { "content-type": "image/png" } }) : new Response("busy", { status: 503 }))) as unknown as typeof fetch;
  const url = "https://example.test/clove-icon.png";
  expect(await fetchImage(url, flaky, () => t)).toBeNull();
  expect(calls).toBe(2);
  // Within the wait it isn't asked again; after it, it is, and a success is kept.
  expect(await fetchImage(url, flaky, () => t)).toBeNull();
  expect(calls).toBe(2);
  up = true;
  t = IMAGE_RETRY_AFTER_MS + 1;
  expect(await fetchImage(url, flaky, () => t)).toBe("data:image/png;base64,AQI=");
  expect(await fetchImage(url, flaky, () => t)).toBe("data:image/png;base64,AQI=");
  expect(calls).toBe(3);
});

test("images are kept on disk: after a restart they come from there, not the network; warmArt fetches them all ahead", async () => {
  const dir = await mkdtemp(join(tmpdir(), "art-"));
  try {
    setArtDir(dir);
    forgetImages();
    let calls = 0;
    const net = (async () => (calls++, new Response(new Uint8Array([7]), { headers: { "content-type": "image/png" } }))) as unknown as typeof fetch;
    const art = { ...names, agentIcons: { a: "https://example.test/a.png", b: "https://example.test/b.png" }, mapArt: { m: "https://example.test/m.png" } };
    expect(await warmArt(art, net)).toEqual({ have: 3, of: 3 });
    expect(calls).toBe(3);
    expect(await readdir(dir)).toHaveLength(3);
    // A restart: memory is empty, the disk isn't; nothing is downloaded again.
    forgetImages();
    const down = (async () => (calls++, new Response("down", { status: 503 }))) as unknown as typeof fetch;
    expect(await fetchImage("https://example.test/a.png", down)).toBe("data:image/png;base64,Bw==");
    expect(await warmArt(art, down)).toEqual({ have: 3, of: 3 });
    expect(calls).toBe(3);
  } finally {
    setArtDir("");
    forgetImages();
  }
});

test("the wishlist card: skin lines, rarest first; exact names are one skin, parts are the line; today's hits glow; unknown names apart", () => {
  const skin = (name: string, weapon: string, collection: string, tier: string) => ({ name, weapon, icon: `https://x/${name}.png`, tier, collection, video: null, level: 1, levelItem: null, levelVideo: null });
  const catalog = {
    skins: {
      a: skin("Reaver Vandal", "Vandal", "Reaver", "prem"),
      b: skin("Reaver Knife", "Melee", "Reaver", "prem"),
      c: skin("Glitchpop Odin", "Odin", "Glitchpop", "excl"),
      d: skin("Prime Vandal", "Vandal", "Prime", "prem"),
      e: { ...skin("Reaver Vandal", "Vandal", "Reaver", "prem"), level: 2 },
    },
    tiers: { prem: { name: "Premium", color: "d1548d" }, excl: { name: "Exclusive", color: "f5955b" } },
  } as never;
  const { groups, unmatched } = wishlistGroups(["Reaver", "prime vandal", "Glitchpop Odin", "Kuronami"], catalog, ["Prime Vandal"]);
  expect(groups.map((g) => `${g.line} ${g.rarity}`)).toEqual(["Glitchpop Exclusive", "Prime Premium", "Reaver Premium"]);
  expect(groups[2]!.tiles.map((t) => t.name)).toEqual(["Reaver Knife", "Reaver Vandal"]);
  expect(groups[1]!.tiles[0]).toMatchObject({ name: "Prime Vandal", inShop: true });
  expect(unmatched).toEqual(["Kuronami"]);
});
