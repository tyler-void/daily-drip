import { afterEach, expect, test } from "bun:test";
import type { CatalogNames } from "../src/catalog.ts";
import { coachPrompt, scoreParts } from "../src/coach.ts";
import { KIT_RULE, kitFacts, kitProblems, KITS, missingJob, usage } from "../src/kits.ts";
import type { MatchRow } from "../src/matchLog.ts";
import { withPerformance } from "../src/performance.ts";
import { type MatchRecap, type RecapPlayer, recapFromHenrikMatch } from "../src/recap.ts";
import { roleFact, roleProfile, setRoleProfiles } from "../src/roles.ts";
import { DEFAULT_STRINGS } from "../src/strings.ts";
import { cannedAppeal, cannedCaptions, cannedJudgement, captionPrompt, factSheet, grounded, judge, judgementPrompt, metricFor, pickVerdict, rank } from "../src/verdict.ts";

const AGENTS = Object.keys(KITS);
const id = (agent: string) => agent.toLowerCase();
const names: CatalogNames = {
  maps: {},
  ranks: {},
  agents: Object.fromEntries(AGENTS.map((a) => [id(a), a])),
  abilities: Object.fromEntries(AGENTS.map((a) => [id(a), Object.fromEntries(Object.entries(KITS[a]!.abilities).map(([slot, k]) => [slot, k.name]))])),
};
const casts = (grenade: number, ability1: number, ability2: number, ultimate: number) => ({ grenade, ability1, ability2, ultimate });
const P = (puuid: string, agent: string, acs: number, perf: number | null, extra: Partial<RecapPlayer> = {}): RecapPlayer => ({
  puuid, riotName: null, teamId: "Blue", partyId: null, agentId: id(agent), tier: 12, kills: 10, deaths: 10, assists: 5, acs, perf, hsPercent: 20, adr: 100, kast: 70, ...extra,
});
const match = (players: RecapPlayer[]): MatchRecap => ({
  matchId: "11111111-0000-0000-0000-000000000000", mapId: "m", mapName: "Ascent", queue: "competitive", startedAt: "2026-12-24T00:00:00.000Z", lengthMinutes: 35, completed: true, rounds: 20, players,
  teams: [{ teamId: "Blue", won: false, roundsWon: 7 }, { teamId: "Red", won: true, roundsWon: 13 }],
});

afterEach(() => setRoleProfiles(() => null));

test("a Sentinel with low ACS and a high Performance Score isn't blamed; one missing score falls back to ACS", () => {
  const players = [P("sentinel", "Killjoy", 120, 310), P("duelist", "Jett", 230, 180), P("smokes", "Omen", 170, 220)];
  const v = pickVerdict(match(players), ["sentinel", "duelist", "smokes"], "both")!;
  expect([v.metric, v.best?.puuid, v.worst?.puuid]).toEqual(["perf", "sentinel", "duelist"]);
  expect(judge(match(players), "sentinel", "blame")!.standing).toBe("top");
  // By score, last can have the most kills: nobody is called a bottom frag for it, on the post or to the model.
  const last = judge(match(players), "duelist", "blame")!;
  expect(judgementPrompt(last, names).user).toContain("Verdict: BOTTOM SCORE");
  for (const text of [judgementPrompt(last, names).user, captionPrompt(v, names, 0, "bottom").user, captionPrompt(v, names, 0, "bottom").system.split("\n")[1]!]) expect(text).not.toMatch(/(top|bottom) frag/i);
  const partly = [players[0]!, players[1]!, P("smokes", "Omen", 170, null)];
  expect(metricFor(partly)).toBe("acs");
  expect(rank(partly).map((p) => p.puuid)).toEqual(["duelist", "smokes", "sentinel"]);
  expect(metricFor([])).toBe("acs");
});

test("HenrikDev's score is read rounded, its parts as they are, and missing stays null", () => {
  const raw = (performance: unknown, queue: string) => ({ metadata: { match_id: "m", is_completed: true, queue: { id: queue } }, rounds: [{}], players: [{ puuid: "a", team_id: "Blue", stats: { score: 200 }, performance }] });
  const read = (performance: unknown, queue = "competitive") => recapFromHenrikMatch(raw(performance, queue))!.players[0]!;
  expect(read({ score: 211.6, breakdown: { adjusted_kills: 0.8, adjusted_deaths: -0.7, plants: null } })).toMatchObject({ perf: 212, perfParts: { kills: 0.8, deaths: -0.7, plants: null, defuses: null } });
  expect(read(undefined)).toMatchObject({ perf: null, perfParts: null });
  expect(read({ score: null })).toMatchObject({ perf: null });
  expect(read({ score: 300 }, "deathmatch")).toMatchObject({ perf: null }); // not that mode's scoreboard
});

test("a match read through Riot gets its scores from HenrikDev, and goes out without them when that fails", async () => {
  let n = 0;
  const riotMatch = () => ({ ...match([P("a", "Jett", 200, null), P("b", "Omen", 150, null)]), matchId: `riot-${++n}` });
  const riot = riotMatch();
  const henrik = match([P("b", "Omen", 1, 300), P("a", "Jett", 1, 250)]);
  let asked = 0;
  const api = (answer: () => Promise<MatchRecap | null>) => ({ match: async () => (asked++, answer()) });
  const full = await withPerformance(riot, api(async () => henrik), "ap");
  expect(full.players.map((p) => [p.puuid, p.acs, p.perf])).toEqual([["a", 200, 250], ["b", 150, 300]]);
  const roundLog = { rounds: [], kills: [] };
  expect((await withPerformance(riotMatch(), api(async () => ({ ...henrik, roundLog })), "ap")).roundLog).toBe(roundLog); // Riot's own data is read without rounds
  for (const [answer, wait] of [[async () => { throw new Error("down"); }], [async () => null], [() => new Promise<null>(() => {}), 5], [async () => match([P("a", "Jett", 1, null)])]] as [() => Promise<MatchRecap | null>, number?][]) {
    const r = riotMatch();
    expect(await withPerformance(r, api(answer), "ap", wait)).toBe(r);
    asked = 0;
    expect(await withPerformance(r, api(async () => henrik), "ap")).toBe(r); // a miss isn't asked for again right away
    expect(asked).toBe(0);
  }
  // One gives up waiting, another gets the shared answer: the match isn't a miss after that.
  const late = riotMatch();
  const slower = api(() => new Promise((resolve) => setTimeout(() => resolve(henrik), 20)));
  const [gaveUp, got] = await Promise.all([withPerformance(late, slower, "ap", 5), withPerformance(late, slower, "ap", 100)]);
  expect([gaveUp.players[0]!.perf, got.players[0]!.perf]).toEqual([null, 250]);
  expect((await withPerformance(late, api(async () => henrik), "ap")).players[0]!.perf).toBe(250);
  // Two people judging the same match at once share one request, and its answer.
  const shared = riotMatch();
  asked = 0;
  const slow = api(() => new Promise((resolve) => setTimeout(() => resolve(henrik), 5)));
  const both = await Promise.all([withPerformance(shared, slow, "ap"), withPerformance(shared, slow, "ap")]);
  expect(both.map((m) => m.players[0]!.perf)).toEqual([250, 250]);
  expect(asked).toBe(1);
  asked = 0;
  for (const skip of [full, { ...riot, queue: "deathmatch" }, { ...riot, completed: false }]) expect(await withPerformance(skip, api(async () => henrik), "ap")).toBe(skip);
  expect(await withPerformance(riot, null, "ap")).toBe(riot);
  expect(asked).toBe(0);
});

const row = (n: number, agent: string, extra: Partial<MatchRow> = {}): MatchRow => ({
  matchId: `m${n}`, at: new Date(Date.UTC(2026, 11, 1) + n * 3_600_000).toISOString(), queue: "competitive", map: "Ascent", puuid: "a", riotName: null, agent, result: "win", kills: 1, deaths: 1, assists: 1, acs: 200, adr: 100, hs: 20, rounds: 20, ...extra,
});

test("the usual role: half of the last 30 competitive matches, else flex, nothing under 10", () => {
  const many = (agent: string, n: number, from: number, extra = {}) => Array.from({ length: n }, (_, i) => row(from + i, agent, extra));
  expect(roleProfile(many("Jett", 9, 0), "a").main).toBeNull();
  expect(roleProfile([...many("Jett", 5, 0), ...many("Omen", 5, 5)], "a")).toMatchObject({ matches: 10, main: "flex", shares: [{ percent: 50 }, { percent: 50 }] });
  expect(roleProfile([...many("Jett", 5, 0), ...many("Omen", 3, 5), ...many("Sova", 2, 8)], "a").main).toBe("Duelist");
  expect(roleProfile([...many("Jett", 4, 0), ...many("Omen", 3, 4), ...many("Sova", 3, 7)], "a").main).toBe("flex");
  // Only the latest 30 count, only competitive ones, only theirs; a logged role beats today's.
  expect(roleProfile([...many("Omen", 40, 0), ...many("Jett", 30, 100), ...many("Sage", 50, 200, { queue: "unrated" }), ...many("Sage", 50, 200, { puuid: "b" })], "a")).toMatchObject({ main: "Duelist", topAgents: ["Jett"] });
  expect(roleProfile(many("Jett", 12, 0, { role: "Initiator" }), "a").main).toBe("Initiator");

  setRoleProfiles(() => ({ matches: 30, main: "Duelist", shares: [{ role: "Duelist", percent: 62 }], topAgents: ["Jett"] }));
  expect(roleFact(P("a", "Killjoy", 100, null), names)).toBe("Role this match: Sentinel. Usually plays Duelist (62% of their last 30 competitive matches), so off-role here.");
  expect(roleFact(P("a", "Jett", 100, null), names)).not.toContain("off-role");
});

test("Omen and Brimstone with the same smokes per round read differently", () => {
  const facts = (agent: string) => kitFacts(P("a", agent, 150, null, { abilities: casts(0, 0, 40, 2) }), names, 20).find((f) => /smoke/.test(f))!;
  expect(facts("Omen")).toBe("Dark Cover: long smoke, 2 uses a round, lasts 15 s, comes back after 40 s; used 40 times in 20 rounds (used often).");
  expect(facts("Brimstone")).toBe("Sky Smoke: long smoke, 3 uses a round, lasts 19.25 s, doesn't come back during a round; used 40 times in 20 rounds.");
});

test("a short smoke is never a controller's, and what needs kills or orbs is never underused", () => {
  const facts = (agent: string) => kitFacts(P("a", agent, 150, null, { abilities: casts(0, 0, 0, 0) }), names, 20).join("\n");
  expect(facts("Jett")).toContain("Cloudburst: short smoke");
  expect(facts("Cypher")).toContain("Cyber Cage: short smoke");
  expect(facts("Viper")).toContain("Poison Cloud: long smoke");
  for (const a of AGENTS) for (const k of Object.values(KITS[a]!.abilities)) if (["kills", "orbs", "points", "fuel"].includes(k.refill)) expect([k.name, usage(k, 0, 20)]).toEqual([k.name, null]);
  expect(facts("Omen")).toContain("Dark Cover: long smoke, 2 uses a round, lasts 15 s, comes back after 40 s; used 0 times in 20 rounds (hardly used)");
});

test("after a patch: a renamed ability or new agent is named, and falls back to its name alone", () => {
  expect(kitProblems(names)).toEqual([]);
  const shouting = { ...names, abilities: { ...names.abilities, omen: { ability2: "DARK COVER" } } };
  expect(kitProblems(shouting)).toEqual([]);
  const patched = { ...names, agents: { ...names.agents, nova: "Nova" }, abilities: { ...names.abilities, omen: { ability2: "Darker Cover" } } };
  expect(kitProblems(patched).sort()).toEqual(["Nova: no kit", "Omen: Dark Cover is now Darker Cover"]);
  expect(kitFacts(P("a", "Omen", 1, null, { abilities: casts(1, 1, 9, 1) }), patched, 20)).toContain("Darker Cover: used 9 times in 20 rounds.");
});

test("a job nobody could do: only for a full team, and Viper's smoke counts as a long one", () => {
  expect(missingJob(["Jett", "Raze", "Sova", "Killjoy", "Sage"])).toBe("block");
  expect(missingJob(["Jett", "Raze", "Sova", "Killjoy", "Viper"])).not.toBe("block");
  expect(missingJob(["Jett", "Cypher", "Raze", "Phoenix", "Omen"])).not.toBe("block");
  expect(missingJob(["Jett", "Raze"])).toBeNull();
  expect(missingJob(["Jett", "Raze", "Sova", "Killjoy", undefined])).toBeNull();
  expect(missingJob(["Jett", "Raze", "Sova", "Killjoy", "Nova"])).toBeNull();
});

test("the line about smokes is true: Sage's and Neon's walls don't make it false", () => {
  expect(missingJob(["Neon", "Raze", "Sova", "Killjoy", "Sage"])).toBe("block");
  expect(DEFAULT_STRINGS.gapBlock).not.toMatch(/wall|block/i);
  for (const [agent, name] of [["Hush", "Displacement"], ["Clove", "Pick-me-up"]] as const) expect(Object.values(KITS[agent]!.abilities).find((k) => k.name === name)?.refill).toBe("kills");
});

test("built-in and own lines give the number people were ranked by, and don't mock last place's aim", () => {
  const top = P("top", "Killjoy", 120, 330);
  const last = P("last", "Jett", 280, 150, { kills: 27, deaths: 17 });
  const m = match([top, P("b", "Omen", 200, 240), P("c", "Sova", 190, 220), last]);
  const said: string[] = [];
  for (let n = 0; n < 12; n++) {
    const v = pickVerdict(m, ["top", "last"], "both")!;
    const c = cannedCaptions(v, (p) => p.puuid, n);
    said.push(c.best!, c.worst!);
    for (const who of ["top", "last"]) for (const mode of ["blame", "praise"] as const) said.push(cannedJudgement(judge(m, who, mode)!, (p) => p.puuid, n), cannedAppeal({ mode, recap: m, player: who === "top" ? top : last }, (p) => p.puuid, n));
  }
  const all = said.join("\n");
  expect(all).toContain("330 Performance Score");
  expect(all).toContain("150 Performance Score");
  expect(all).not.toMatch(/ACS|decorative|top.frag|bottom.frag|sixth player/i);
  // Without scores, ACS as before.
  const plain = match([P("a", "Jett", 280, null), P("b", "Omen", 200, null), P("c", "Sova", 90, null)]);
  expect(Array.from({ length: 6 }, (_, n) => cannedJudgement(judge(plain, "a", "praise")!, (p) => p.puuid, n)).join()).toContain("280 ACS");
});

test("one teammate without a score: the squad and the facts use the same measure", () => {
  const m = match([P("a", "Jett", 280, 150), P("b", "Omen", 120, 330), P("c", "Sova", 190, null)]);
  const v = pickVerdict(m, ["a", "b"], "both")!;
  expect([v.metric, v.best?.puuid]).toEqual(["acs", "a"]);
  expect(captionPrompt(v, names, 0, "mvp").system).toContain("best by ACS");
  expect(factSheet(m, v.best!, names).text).toContain("Their place by ACS: #1 of 3");
  const enemy = { ...P("e", "Sage", 100, null), teamId: "Red" };
  const lobby = match([P("a", "Jett", 280, 150), P("b", "Omen", 120, 330), P("c", "Sova", 190, 200), enemy]);
  expect(factSheet(lobby, lobby.players[1]!, names).text).toContain("Their place by Performance Score: #1 of 3 on their team (TOP SCORE), #3 of 4 in the lobby by ACS.");
});

test("both prompts carry the rule on what casts can't say", () => {
  const m = match([P("a", "Omen", 200, 200), P("b", "Jett", 210, 210), P("c", "Sova", 220, 220)]);
  expect(coachPrompt(m, ["a"], names).prompt).toContain(KIT_RULE);
  expect(judgementPrompt(judge(m, "a", "blame")!, names).system).toContain(KIT_RULE);
});

test("an ability's own numbers can't be quoted as the player's", () => {
  const p = P("a", "Omen", 150, 212, { abilities: casts(3, 7, 33, 2) });
  const { text, numbers } = factSheet(match([p, P("b", "Jett", 200, 250), P("c", "Sova", 180, 230)]), p, names);
  expect(text).toContain("Their place by Performance Score: #3 of 3");
  expect(text).toContain("Role this match: Controller");
  expect(grounded("{name} smoked 33 times", numbers)).toBe(true);
  expect(grounded("{name} waited 40 seconds", numbers)).toBe(false);
});

test("the coach reads score parts as words against the lobby, never as numbers, and unknown as unknown", () => {
  const parts = (kills: number | null, deaths: number) => ({ damage: 100, kills, deaths, trades: 0.2, assists: 0.3, utility: 2.123, plants: null, defuses: null });
  const lobby = [1.9, 0.8, 0.8, 0.8, 0.8, 0.8].map((k, i) => P(`p${i}`, "Jett", 200, 200, { perfParts: parts(k, i === 0 ? -1.07 : -0.7) }));
  const said = scoreParts(match(lobby), lobby[0]!)!;
  expect(said).toContain("kills well above the lobby's average");
  expect(said).toContain("staying alive well below the lobby's average"); // -1.07 is more deaths, not fewer
  expect(said).not.toMatch(/\d|utility/);
  const blank = P("x", "Jett", 200, 200, { perfParts: parts(null, -0.7) });
  expect(scoreParts(match([blank, ...lobby]), blank)).toContain("kills unknown");
  const { prompt } = coachPrompt(match(lobby), ["p0"], names);
  expect(prompt).toContain("Coach the role they played");
  expect(prompt).not.toContain("2.123");
});
