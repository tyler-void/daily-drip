import { expect, test } from "bun:test";
import type { Henrik } from "../src/henrik.ts";
import { matchToJudge, createMatchCache, findMatch, nthMatch, parseMatchPick, type Person, playerChoices, recentMatches, resolvePlayer } from "../src/recapLookup.ts";
import type { MatchRecap } from "../src/recap.ts";
import type { PdApi } from "../src/recapPoll.ts";
import { LoginDeadError } from "../src/riot/login.ts";

const people: Person[] = [
  { discordUserId: "1", discordUsername: "tyler", riotName: "john whiff#1TAP", puuid: "p1", linked: true, region: null },
  { discordUserId: "2", discordUsername: ".a.pal", riotName: "PALLY#0002", puuid: "p2", linked: true, region: null },
  { discordUserId: "3", discordUsername: "friendo", riotName: "Friend#0003", puuid: "p3", linked: false, region: "ap" },
];
const henrik: Henrik = {
  account: async (id) => (id === "Other#1234" ? { puuid: "p9", name: "Other", tag: "1234", region: "eu" } : null),
  newestMatch: async () => null,
  matches: async () => [],
  rrHistory: async () => [],
  match: async () => null,
};

test("autocomplete: people the bot knows by Discord or Riot name, labelled with both; a typed Riot ID to look up", () => {
  expect(playerChoices(people, "")).toEqual([
    { name: ".a.pal (PALLY#0002)", value: "user:2" },
    { name: "friendo (Friend#0003)", value: "user:3" },
    { name: "tyler (john whiff#1TAP)", value: "user:1" },
  ]);
  expect(playerChoices(people, "pally")).toEqual([{ name: ".a.pal (PALLY#0002)", value: "user:2" }]);
  expect(playerChoices(people, "Other#1234")).toEqual([{ name: "Look up Other#1234", value: "riot:Other#1234" }]);
  // A Riot ID the bot already knows isn't offered as a lookup.
  expect(playerChoices(people, "Friend#0003").map((c) => c.value)).toEqual(["user:3"]);
});

test("resolvePlayer: empty is the caller; autocomplete values; Riot IDs, known or looked up; Discord usernames", async () => {
  expect(await resolvePlayer("", "2", people, henrik)).toMatchObject({ ok: true, value: { kind: "person", person: { discordUserId: "2" } } });
  expect(await resolvePlayer("user:3", "1", people, henrik)).toMatchObject({ ok: true, value: { person: { riotName: "Friend#0003" } } });
  expect(await resolvePlayer("pally#0002", "1", people, henrik)).toMatchObject({ ok: true, value: { person: { discordUserId: "2" } } });
  expect(await resolvePlayer("riot:Other#1234", "1", people, henrik)).toMatchObject({ ok: true, value: { kind: "riot", account: { puuid: "p9", region: "eu" } } });
  expect(await resolvePlayer("@friendo", "1", people, henrik)).toMatchObject({ ok: true, value: { person: { discordUserId: "3" } } });
  expect(await resolvePlayer("pal", "1", people, henrik)).toMatchObject({ ok: true, value: { person: { discordUserId: "2" } } });
});

test("resolvePlayer refuses what it can't place", async () => {
  expect((await resolvePlayer("", "99", people, henrik)).ok).toBe(false);
  expect((await resolvePlayer("Nobody#0000", "1", people, henrik)).ok).toBe(false);
  expect((await resolvePlayer("Other#1234", "1", people, null)).ok).toBe(false); // no HenrikDev key
  expect((await resolvePlayer("zzz", "1", people, henrik)).ok).toBe(false);
  expect(await resolvePlayer("r", "1", people, henrik)).toMatchObject({ ok: false, reason: expect.stringContaining("matches 2 people") });
});

test("a linked person whose sign-in is dead is read through HenrikDev; without HenrikDev the error stands", async () => {
  const dead: PdApi = {
    session: async () => { throw new LoginDeadError("the refresh: the sign-in is no longer valid"); },
    dropSession: () => {},
    history: async () => [],
    details: async () => { throw new Error("unused"); },
    rr: async () => [],
  };
  const match = { matchId: "m1", queue: "unrated", completed: true, players: [{ puuid: "p2" }] } as MatchRecap;
  const viaHenrik: Henrik = { ...henrik, matches: async (region, puuid, n) => (region === "ap" && puuid === "p2" && n === 1 ? [match] : []) };
  const target = { kind: "person" as const, person: people[1]! };
  expect(await nthMatch(target, 1, { pd: dead, henrik: viaHenrik })).toEqual({ ok: true, value: { recap: match, puuid: "p2", rr: {} } });
  await expect(nthMatch(target, 1, { pd: dead, henrik: null })).rejects.toBeInstanceOf(LoginDeadError);
});

test("the match option: empty is the latest, a number counts back, a match ID picks that match", () => {
  expect(parseMatchPick(null)).toEqual({ ok: true, value: { n: 1 } });
  expect(parseMatchPick("3")).toEqual({ ok: true, value: { n: 3 } });
  expect(parseMatchPick("4DBD625D-1111-2222-3333-444444444444")).toEqual({ ok: true, value: { matchId: "4dbd625d-1111-2222-3333-444444444444" } });
  expect(parseMatchPick("11").ok).toBe(false);
  expect(parseMatchPick("ascent").ok).toBe(false);
});

test("a match ID: details from the cache or HenrikDev; the player has to have played in it", async () => {
  const m = { matchId: "aaaaaaaa-1111-2222-3333-444444444444", queue: "unrated", completed: true, players: [{ puuid: "p3" }] } as MatchRecap;
  let fetched = 0;
  const h: Henrik = { ...henrik, match: async (_region, id) => (fetched++, id === m.matchId ? m : null) };
  const cache = createMatchCache();
  const friend = { kind: "person" as const, person: people[2]! };
  expect(await findMatch(friend, { matchId: m.matchId }, { pd: null, henrik: h, cache })).toMatchObject({ ok: true, value: { recap: m, puuid: "p3" } });
  expect(await findMatch(friend, { matchId: m.matchId }, { pd: null, henrik: h, cache })).toMatchObject({ ok: true });
  expect(fetched).toBe(1);
  const other = { kind: "person" as const, person: people[1]! };
  expect(await findMatch(other, { matchId: m.matchId }, { pd: null, henrik: h, cache })).toMatchObject({ ok: false, reason: expect.stringContaining("didn't play") });
});

test("recent matches: a linked person's list comes from their session, with details the cache already has", async () => {
  const known = { matchId: "m-1", queue: "competitive", completed: true, players: [] } as unknown as MatchRecap;
  const cache = createMatchCache();
  cache.set(known);
  const pd: PdApi = {
    session: async () => ({}) as never,
    dropSession: () => {},
    history: async (_s, n) => [{ matchId: "m-1", startedAt: "2026-12-02T00:00:00.000Z", queue: "competitive" }, { matchId: "m-2", startedAt: "2026-12-01T00:00:00.000Z", queue: "unrated" }].slice(0, n),
    details: async () => { throw new Error("unused"); },
    rr: async () => [],
  };
  const list = await recentMatches({ kind: "person", person: people[0]! }, 10, { pd, henrik: null, cache });
  expect(list.map((m) => [m.matchId, m.recap === known])).toEqual([["m-1", true], ["m-2", false]]);
});

test("a match about to be judged gets its scores, and keeps them for the next click", async () => {
  const bare = { matchId: "aaaaaaaa-0000-0000-0000-000000000000", completed: true, players: [{ puuid: "x", perf: null }] } as never;
  const scored = { matchId: "aaaaaaaa-0000-0000-0000-000000000000", completed: true, players: [{ puuid: "x", perf: 200 }] } as never;
  const cache = createMatchCache();
  cache.set(bare);
  const deps = { pd: null, henrik: null, cache, topUp: async () => scored };
  expect(await matchToJudge("aaaaaaaa-0000-0000-0000-000000000000", [], deps)).toBe(scored);
  expect(cache.get("aaaaaaaa-0000-0000-0000-000000000000")).toBe(scored);
});

test("a kept match loses its rounds: they're most of its size, and nobody asks a kept match for them", () => {
  const cache = createMatchCache();
  cache.set({ matchId: "m-big", completed: true, players: [], roundLog: { rounds: [], kills: [] } } as never);
  expect(cache.get("m-big")).toEqual({ matchId: "m-big", completed: true, players: [], roundLog: undefined } as never);
});
