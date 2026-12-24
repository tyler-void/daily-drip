// A synthetic E11 match built on the field names spike S2 confirmed. No real players' data.

import { expect, test } from "bun:test";
import { addRoundStats, economyOf, pistolRounds, type RecapPlayer as RP, recapFromHenrikMatch, recapFromMatchDetails, teamByAcs, teamResult } from "../src/recap.ts";

const A = "aaaaaaaa-0000-0000-0000-00000000000a";
const B = "bbbbbbbb-0000-0000-0000-00000000000b";
const C = "cccccccc-0000-0000-0000-00000000000c";
const D = "dddddddd-0000-0000-0000-00000000000d";

/** Two rounds; A and B on Blue, C and D on Red. */
function match(overrides: Record<string, unknown> = {}) {
  return {
    matchInfo: {
      matchId: "m-1",
      mapId: "/Game/Maps/Ascent/Ascent",
      queueID: "competitive",
      gameStartMillis: Date.parse("2026-11-24T15:00:00Z"),
      gameLengthMillis: 38 * 60_000 + 20_000,
      isCompleted: true,
    },
    players: [
      { subject: A, gameName: "Tyler", tagLine: "0001", teamId: "Blue", partyId: "p1", characterId: "ADD6443A-41BD-E414-F6AD-E58D267F4E95", competitiveTier: 13, stats: { score: 540, roundsPlayed: 2, kills: 4, deaths: 1, assists: 1 } },
      { subject: B, gameName: "Friend", tagLine: "0002", teamId: "Blue", partyId: "p1", characterId: "x-sova", competitiveTier: 12, stats: { score: 301, roundsPlayed: 2, kills: 2, deaths: 2, assists: 3 } },
      { subject: C, gameName: "Rando", tagLine: "0003", teamId: "Red", partyId: "p2", characterId: "x-raze", competitiveTier: 0, stats: { score: 400, roundsPlayed: 2, kills: 3, deaths: 3, assists: 0 } },
      // Riot sometimes sends no stats (valapidocs).
      { subject: D, gameName: "Ghost", tagLine: "0004", teamId: "Red", partyId: "p3", characterId: "x-omen", competitiveTier: 0, stats: null },
    ],
    teams: [
      { teamId: "Red", won: false, roundsWon: 9, roundsPlayed: 22 },
      { teamId: "Blue", won: true, roundsWon: 13, roundsPlayed: 22 },
    ],
    roundResults: [
      {
        playerStats: [
          // A: two damage entries in round 1.
          { subject: A, damage: [ { receiver: C, damage: 150, headshots: 1, bodyshots: 2, legshots: 0 }, { receiver: D, damage: 100, headshots: 0, bodyshots: 1, legshots: 1 } ] },
          { subject: C, damage: [{ receiver: A, damage: 80, headshots: 0, bodyshots: 3, legshots: 0 }] },
          { subject: B, damage: [] },
        ],
      },
      { playerStats: [{ subject: A, damage: [{ receiver: C, damage: 74, headshots: 1, bodyshots: 0, legshots: 0 }] }] },
    ],
    ...overrides,
  };
}

test("match info: id, map, queue (Riot's queueID key), start, length in minutes, completed, rounds", () => {
  const r = recapFromMatchDetails(match());
  expect(r).toMatchObject({ matchId: "m-1", mapId: "/Game/Maps/Ascent/Ascent", queue: "competitive", startedAt: "2026-11-24T15:00:00.000Z", lengthMinutes: 38, completed: true, rounds: 2 });
  expect(r?.teams).toEqual([
    { teamId: "Red", won: false, roundsWon: 9 },
    { teamId: "Blue", won: true, roundsWon: 13 },
  ]);
});

test("the spec's formulas: ACS = score/rounds, HS% over every damage entry, ADR = damage/rounds", () => {
  const a = recapFromMatchDetails(match())?.players.find((p) => p.puuid === A);
  // ACS 540/2 = 270. Shots: head 1+0+1 = 2, body 2+1+0 = 3, leg 0+1+0 = 1 -> 2/6 = 33%, 3/6 = 50%, 1/6 = 17%.
  // Damage 324/2 = 162; taken: C hit A for 80 -> 40 per round.
  expect(a).toEqual({
    puuid: A,
    riotName: "Tyler#0001",
    teamId: "Blue",
    partyId: "p1",
    agentId: "add6443a-41bd-e414-f6ad-e58d267f4e95",
    tier: 13,
    kills: 4,
    deaths: 1,
    assists: 1,
    acs: 270,
    perf: null,
    perfParts: null,
    hsPercent: 33,
    adr: 162,
    bodyPercent: 50,
    legPercent: 17,
    damageTaken: 40,
    abilities: null,
    afkRounds: 0,
    economy: null,
  });
});

test("ability casts, AFK rounds and money from Riot's match data; guns by pistol, eco and buy rounds", () => {
  const m = match();
  m.players[0] = { ...m.players[0], stats: { ...m.players[0]!.stats, abilityCasts: { grenadeCasts: 4, ability1Casts: 7, ability2Casts: 12, ultimateCasts: 3 } }, behaviorFactors: { afkRounds: 2 } } as never;
  m.roundResults = Array.from({ length: 14 }, (_, r) => ({
    playerStats: [{ subject: A, damage: [], economy: { spent: 1000 + r * 100, loadoutValue: r === 0 || r === 12 ? 800 : r % 3 === 0 ? 1500 : 4500, weapon: r === 0 || r === 12 ? "GHOST" : r % 3 === 0 ? "sheriff" : "vandal" } }],
  })) as never;
  const a = recapFromMatchDetails(m)!.players.find((p) => p.puuid === A)!;
  expect(a.abilities).toEqual({ grenade: 4, ability1: 7, ability2: 12, ultimate: 3 });
  expect(a.afkRounds).toBe(2);
  // Spent 1000..2300 over 14 rounds: 1650 on average. Weapons are kept as Riot's lowercase UUIDs.
  expect(a.economy).toMatchObject({ avgSpent: 1650, pistol: "ghost", eco: "sheriff", buy: "vandal", buyGuns: 1 });
});

test("pistol rounds are the first of each half: 12-round halves, 4 in swiftplay", () => {
  expect(pistolRounds("competitive")).toEqual([0, 12]);
  expect(pistolRounds("swiftplay")).toEqual([0, 4]);
  expect(pistolRounds("deathmatch")).toEqual([0]);
  expect(economyOf([], "competitive")).toBeNull();
  expect(economyOf([{ round: 0, loadout: 800, weapon: "Classic" }], "competitive", 2491)).toEqual({ avgSpent: 2491, avgLoadout: 800, pistol: "Classic", eco: null, buy: null, buyGuns: 0 });
  // The real Breeze swiftplay match: a different gun every buy round is no favourite, not "the first one".
  const breeze = [[700, "Classic"], [2650, "Marshal"], [2500, "Sheriff"], [5400, "Phantom"], [700, "Classic"], [1150, "Marshal"], [4100, "Outlaw"], [3950, "Guardian"], [4700, "Operator"]].map(([loadout, weapon], round) => ({ round, loadout: loadout as number, weapon: weapon as string }));
  expect(economyOf(breeze, "swiftplay", 4428)).toEqual({ avgSpent: 4428, avgLoadout: 2872, pistol: "Classic", eco: "Marshal", buy: null, buyGuns: 6 });
});

test("no damage entries: HS% unknown, ADR 0; no stats at all: K/D/A and ACS unknown", () => {
  const r = recapFromMatchDetails(match());
  expect(r?.players.find((p) => p.puuid === B)).toMatchObject({ acs: 151, hsPercent: null, adr: 0 });
  expect(r?.players.find((p) => p.puuid === D)).toMatchObject({ kills: null, deaths: null, assists: null, acs: null, hsPercent: null, adr: null });
});

test("a match Riot is still processing is marked not completed", () => {
  const m = match();
  m.matchInfo.isCompleted = false;
  expect(recapFromMatchDetails(m)?.completed).toBe(false);
});

test("anything that isn't a match gives null", () => {
  expect(recapFromMatchDetails(null)).toBeNull();
  expect(recapFromMatchDetails({ errorCode: "RESOURCE_NOT_FOUND" })).toBeNull();
  expect(recapFromMatchDetails({ matchInfo: { matchId: "m" }, players: [] })).toBeNull();
});

test("team result for the tracked players: victory, defeat, draw, split, or none tracked", () => {
  const r = recapFromMatchDetails(match())!;
  expect(teamResult(r, [A, B])).toEqual({ kind: "victory", teamId: "Blue", score: "13–9" });
  expect(teamResult(r, [C])).toEqual({ kind: "defeat", teamId: "Red", score: "9–13" });
  expect(teamResult(r, [A, C])).toEqual({ kind: "split", score: "9–13" });
  expect(teamResult(r, ["nobody"])).toBeNull();
  const draw = recapFromMatchDetails(match({ teams: [ { teamId: "Red", won: false, roundsWon: 12 }, { teamId: "Blue", won: false, roundsWon: 12 } ] }))!;
  expect(teamResult(draw, [A])).toEqual({ kind: "draw", teamId: "Blue", score: "12–12" });
});

test("a team's players sorted by ACS, those without stats last", () => {
  const r = recapFromMatchDetails(match())!;
  expect(teamByAcs(r, "Blue").map((p) => p.puuid)).toEqual([A, B]);
  expect(teamByAcs(r, "Red").map((p) => p.puuid)).toEqual([C, D]);
});

// ---------- HenrikDev v4 (H2) ----------


/** The same two players' totals as the E11 fixture above, in HenrikDev's shape. */
function henrikMatch() {
  return {
    metadata: {
      match_id: "m-1",
      map: { id: "7eaecc1b-4337-bbf6-6ab9-04b8f06b3319", name: "Ascent" },
      queue: { id: "competitive", name: "Competitive", mode_type: "Standard" },
      started_at: "2026-11-24T15:00:00.000Z",
      game_length_in_ms: 38 * 60_000 + 20_000,
      is_completed: true,
    },
    players: [
      { puuid: A, name: "Tyler", tag: "0001", team_id: "Blue", party_id: "p1", agent: { id: "ADD6443A-41BD-E414-F6AD-E58D267F4E95", name: "Jett" }, tier: { id: 13, name: "Gold 2" }, stats: { score: 540, kills: 4, deaths: 1, assists: 1, headshots: 2, bodyshots: 3, legshots: 1, damage: { dealt: 324, received: 80 } } },
      { puuid: D, name: "Ghost", tag: "0004", team_id: "Red", party_id: "p3", agent: { id: "x-omen" }, tier: { id: 0 }, stats: null },
    ],
    teams: [
      { team_id: "Red", rounds: { won: 9, lost: 13 }, won: false },
      { team_id: "Blue", rounds: { won: 13, lost: 9 }, won: true },
    ],
    rounds: [{}, {}],
  };
}

test("H2: the same formulas give the same numbers as E11 for the same totals", () => {
  const fromHenrik = recapFromHenrikMatch(henrikMatch())!;
  const fromRiot = recapFromMatchDetails(match())!;
  const a = fromHenrik.players.find((p) => p.puuid === A);
  expect(a).toEqual(fromRiot.players.find((p) => p.puuid === A));
  expect(fromHenrik).toMatchObject({ matchId: "m-1", mapName: "Ascent", queue: "competitive", startedAt: "2026-11-24T15:00:00.000Z", lengthMinutes: 38, completed: true, rounds: 2 });
  expect(fromHenrik.teams).toEqual(fromRiot.teams);
  expect(fromHenrik.players.find((p) => p.puuid === D)).toMatchObject({ kills: null, acs: null, hsPercent: null, adr: null });
});

test("H2: anything that isn't a match gives null", () => {
  expect(recapFromHenrikMatch(null)).toBeNull();
  expect(recapFromHenrikMatch({ metadata: { match_id: "m" }, players: [] })).toBeNull();
});

test("round stats: first kills and deaths, KAST with trades, 4Ks and aces by different enemies, plants and defuses", () => {
  const mk = (puuid: string, teamId: string): RP => ({ puuid, riotName: null, teamId, partyId: null, agentId: "", tier: 0, kills: 0, deaths: 0, assists: 0, acs: 0, hsPercent: null, adr: null });
  const players = [mk("a1", "A"), mk("a2", "A"), mk("b1", "B"), mk("b2", "B"), mk("b3", "B"), mk("b4", "B"), mk("b5", "B")];
  const k = (round: number, time: number, killer: string, victim: string, assistants: string[] = []) => ({ round, time, killer, victim, assistants });
  addRoundStats(players, {
    rounds: 3,
    kills: [
      // Round 0: a1 aces; b1 opens on a2 first, and a1 trades him 2 s later.
      k(0, 1000, "b1", "a2"),
      k(0, 3000, "a1", "b1"),
      k(0, 4000, "a1", "b2"),
      k(0, 5000, "a1", "b3"),
      k(0, 6000, "a1", "b4"),
      k(0, 7000, "a1", "b5"),
      // Round 1: a1 kills 4 different enemies plus a revived one again (still a 4K), a teamkill, and dies untraded.
      k(1, 500, "a1", "b1"),
      k(1, 900, "a1", "b2"),
      k(1, 1200, "a1", "b3"),
      k(1, 1500, "a1", "b1"),
      k(1, 1800, "a1", "b4"),
      k(1, 2000, "a1", "a2"),
      k(1, 9000, "b5", "a1", ["b4"]),
    ],
    planters: [null, "a1", null],
    defusers: ["b2", null, null],
  });
  const by = (id: string) => players.find((p) => p.puuid === id)!;
  expect([by("a1").firstKills, by("b1").firstKills, by("a2").firstDeaths, by("b1").firstDeaths]).toEqual([1, 1, 1, 1]);
  expect([by("a1").aces, by("a1").fourKs]).toEqual([1, 1]);
  // a2: traded in round 0, killed by a teammate in round 1 (no K/A/S/T), survived round 2: 2 of 3.
  expect(by("a2").kast).toBe(67);
  // a1: kills in rounds 0 and 1, survived round 2.
  expect(by("a1").kast).toBe(100);
  // b4: died untraded in round 0, assisted in round 1, survived round 2.
  expect(by("b4").kast).toBe(67);
  expect([by("a1").plants, by("b2").defuses]).toEqual([1, 1]);
});

test("round stats are left out when a source has no kills", () => {
  const p: RP = { puuid: "x", riotName: null, teamId: "A", partyId: null, agentId: "", tier: 0, kills: 1, deaths: 0, assists: 0, acs: 1, hsPercent: null, adr: null };
  addRoundStats([p], { rounds: 5, kills: [], planters: [], defusers: [] });
  expect(p.kast).toBeUndefined();
  expect(p.aces).toBeUndefined();
});

test("a fall or their own spike is neither a kill, nor a first kill, nor a trade", () => {
  const p = (puuid: string, teamId: string) => ({ puuid, teamId, kills: 0, deaths: 0, assists: 0 }) as unknown as RP;
  const players = [p("a", "Blue"), p("b", "Blue"), p("x", "Red")];
  const kill = (killer: string, victim: string, time: number, round = 0) => ({ round, time, killer, victim, assistants: [] });
  addRoundStats(players, { rounds: 2, kills: [kill("a", "a", 1), kill("x", "b", 1, 1)], planters: [], defusers: [] });
  expect(players.map((q) => [q.puuid, q.kast, q.firstKills, q.firstDeaths])).toEqual([["a", 50, 0, 1], ["b", 50, 0, 1], ["x", 100, 1, 0]]);
});
