import { expect, test } from "bun:test";
import type { CatalogNames } from "../src/catalog.ts";
import { ago, createMatchPicker, matchLabel } from "../src/matchPicker.ts";
import type { MatchRecap } from "../src/recap.ts";
import { createMatchCache, type Person } from "../src/recapLookup.ts";
import type { PdApi } from "../src/recapPoll.ts";

const NOW = Date.parse("2026-12-02T12:00:00Z");
const names: CatalogNames = { maps: { "/m/ascent": "Ascent" }, agents: { jett: "Jett" }, ranks: {} };
const me: Person = { discordUserId: "1", discordUsername: "tyler", riotName: "Tyler#1", puuid: "p1", linked: true, region: null };
const recap = (matchId: string, won: boolean): MatchRecap => ({
  matchId, mapId: "/m/ascent", queue: "competitive", startedAt: "2026-12-02T09:00:00.000Z", lengthMinutes: 30, completed: true, rounds: 22,
  teams: [{ teamId: "Blue", won, roundsWon: won ? 13 : 9 }, { teamId: "Red", won: !won, roundsWon: won ? 9 : 13 }],
  players: [{ puuid: "p1", riotName: null, teamId: "Blue", partyId: null, agentId: "jett", tier: 0, kills: 21, deaths: 14, assists: 5, acs: 260, hsPercent: 20, adr: 150 }],
});

test("labels: number, result, map, mode, agent and K/D/A, and how long ago; just the basics without details", () => {
  expect(ago("2026-12-02T11:30:00Z", NOW)).toBe("30m ago");
  expect(ago("2026-11-29T12:00:00Z", NOW)).toBe("3d ago");
  const full = { matchId: "m-1", startedAt: "2026-12-02T09:00:00.000Z", queue: "competitive", recap: recap("m-1", true) };
  expect(matchLabel(0, full, "p1", names, NOW)).toBe("1 · Victory 13–9 · Ascent · Competitive · Jett 21/14/5 · 3h ago");
  expect(matchLabel(1, { ...full, recap: undefined }, "p1", names, NOW)).toBe("2 · Competitive · 3h ago");
});

function picker(historyDelayMs = 0) {
  const cache = createMatchCache();
  let details = 0;
  const pd: PdApi = {
    session: async () => ({}) as never,
    dropSession: () => {},
    history: async () => {
      await Bun.sleep(historyDelayMs);
      return [
        { matchId: "m-1", startedAt: "2026-12-02T09:00:00.000Z", queue: "competitive" },
        { matchId: "m-2", startedAt: "2026-12-01T09:00:00.000Z", queue: "competitive" },
      ];
    },
    details: async (_s, id) => (details++, recap(id, id === "m-1")),
    rr: async () => [],
  };
  const p = createMatchPicker({ people: () => [me], lookup: { pd, henrik: null, cache }, names: () => names, now: () => NOW, budgetMs: 50 });
  return { p, cache, details: () => details };
}

test("the caller's recent matches, values are match IDs, with details on the first open when they come in time", async () => {
  const x = picker();
  const first = await x.p.choices("1", null, "");
  expect(first.map((c) => c.value)).toEqual(["m-1", "m-2"]);
  expect(x.details()).toBe(2);
  const next = await x.p.choices("1", null, "");
  expect(x.details()).toBe(2); // cached
  expect(next.map((c) => c.name)).toEqual(["1 · Victory 13–9 · Ascent · Competitive · Jett 21/14/5 · 3h ago", "2 · Defeat 9–13 · Ascent · Competitive · Jett 21/14/5 · 1d ago"]);
  // Typing filters: a number picks that match, words filter the labels.
  expect((await x.p.choices("1", null, "2")).map((c) => c.value)).toEqual(["m-2"]);
  expect((await x.p.choices("1", null, "victory")).map((c) => c.value)).toEqual(["m-1"]);
});

test("a slow list says it's loading instead of missing Discord's 3 seconds; an unknown player gets nothing", async () => {
  const x = picker(200);
  expect((await x.p.choices("1", null, ""))[0]!.name).toContain("Loading");
  expect(await x.p.choices("1", "nobody-known", "")).toEqual([]);
});

test("a player whose own sign-in died still gets full labels: details are read through someone else's session", async () => {
  const cache = createMatchCache();
  const friend: Person = { discordUserId: "2", discordUsername: "pally", riotName: "PALLY#0002", puuid: "p2", linked: true, region: null };
  const sessionsTried: string[] = [];
  const pd: PdApi = {
    session: async (e) => {
      sessionsTried.push(e.puuid);
      if (e.puuid === "p2" && sessionsTried.filter((p) => p === "p2").length > 1) throw new Error("the refresh: the sign-in is no longer valid");
      return { puuid: e.puuid } as never;
    },
    dropSession: () => {},
    history: async () => [{ matchId: "m-1", startedAt: "2026-12-02T09:00:00.000Z", queue: "competitive" }],
    details: async (s, id) => {
      if ((s as unknown as { puuid: string }).puuid === "p2") throw new Error("dead");
      return { ...recap(id, true), players: [{ ...recap(id, true).players[0]!, puuid: "p2" }] };
    },
    rr: async () => [],
  };
  const p = createMatchPicker({ people: () => [friend, me], lookup: { pd, henrik: null, cache }, names: () => names, now: () => NOW, budgetMs: 200 });
  const choices = await p.choices("1", "user:2", "");
  expect(choices[0]!.name).toBe("1 · Victory 13–9 · Ascent · Competitive · Jett 21/14/5 · 3h ago");
  // The owner's session (p1) read it; the friend's own was tried last, if at all.
  expect(sessionsTried.indexOf("p1")).toBeGreaterThan(-1);
});

test("one deadline for the whole answer: a slow lookup plus a slow list still answers in time (Discord's 3 s)", async () => {
  const henrik = {
    account: async () => (await Bun.sleep(150), { puuid: "p9", name: "Pal", tag: "5665", region: "ap" }),
    newestMatch: async () => null,
    matches: async () => (await Bun.sleep(150), []),
    rrHistory: async () => [],
    match: async () => null,
  };
  const p = createMatchPicker({ people: () => [me], lookup: { pd: null, henrik, cache: createMatchCache() }, names: () => names, now: () => NOW, budgetMs: 200 });
  const t = performance.now();
  const choices = await p.choices("1", "riot:Pal#5665", "");
  expect(performance.now() - t).toBeLessThan(280);
  expect(choices[0]!.name).toContain("Loading");
  // The next keystroke finds the list ready.
  await Bun.sleep(150);
  expect(await p.choices("1", "riot:Pal#5665", "")).toEqual([]);
});
