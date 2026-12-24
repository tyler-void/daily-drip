import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeathCommands } from "../src/deathCommands.ts";
import { createEventFill } from "../src/eventFill.ts";
import { bullets, createEventStore, type Death, type EventStore, eventsOf, type MatchEvents, matchEvents, type PlayerEvents, type Point, repeatedSpot, type RoundLog, sillyReasons } from "../src/events.ts";
import { onMinimap, panelSvg } from "../src/notify/deathMap.ts";
import { playerLines, roundText } from "../src/notify/roundText.ts";
import { recapFromHenrikMatch } from "../src/recap.ts";
import { type Roster, turnOff, turnOn } from "../src/roster.ts";

// Me and two mates (Blue) against three enemies (Red).
const TEAMS = new Map([["me", "Blue"], ["m1", "Blue"], ["m2", "Blue"], ["e1", "Red"], ["e2", "Red"], ["e3", "Red"]]);
const FAR: Point = [9000, 9000];
type Kill = [killer: string, victim: string, time: number, at?: Point, where?: Record<string, Point>];
const round = (kills: Kill[], mine: { dealt?: number; hits?: [number, number, number]; weapon?: string; away?: boolean } = {}, winner = "Red", attackers = "Blue") => ({ kills, stats: { me: { dealt: mine.dealt ?? 0, hits: mine.hits ?? [0, 0, 0], hitWho: 0, weapon: mine.weapon ?? "Vandal", away: mine.away ?? false } }, winner, attackers });
const logOf = (rounds: ReturnType<typeof round>[]): RoundLog => ({
  rounds: rounds.map(({ stats, winner, attackers }) => ({ stats, winner, attackers }) as never),
  kills: rounds.flatMap((r, i) => r.kills.map(([killer, victim, time, at = [0, 0], where = { m1: FAR, m2: FAR }]) => ({ round: i, time, killer, victim, at, where }))),
});
const mine = (rounds: ReturnType<typeof round>[], role: string | null = "Duelist") => eventsOf(logOf(rounds), TEAMS, "me", "Jett", role);
const kinds = (d: Death | undefined) => d?.silly?.map((r) => r.kind);

test("a silly peek: first to die, no damage, nobody near", () => {
  const [d] = mine([round([["e1", "me", 5]])]).deaths;
  expect(d).toMatchObject({ round: 1, side: "attack", traded: false, nearest: 12728 });
  expect(kinds(d)).toEqual(["first", "noDamage", "alone"]);
});

test("not silly: with a kill, traded, last alive, a mate near, damage dealt, or by a teammate", () => {
  const not = (kills: Kill[], stats = {}) => expect(mine([round(kills, stats)]).deaths[0]!.silly).toBeUndefined();
  not([["e1", "me", 5], ["me", "e2", 6]]); // a molly that killed after they died still counts as a kill
  not([["e1", "me", 5], ["m1", "e1", 9]]);
  not([["e1", "m1", 1], ["e1", "m2", 2], ["e1", "me", 5]]);
  not([["e1", "me", 5, [0, 0], { m1: [100, 0], m2: FAR }]]);
  not([["e1", "me", 5]], { dealt: 40 });
  not([["m1", "me", 5]]);
  not([["e1", "me", 5]], { away: true });
  // A trade after the window, or of someone else, is no trade.
  expect(kinds(mine([round([["e1", "me", 5], ["m1", "e1", 5006]])]).deaths[0])).toHaveLength(3);
});

test("the same corner counts from an earlier round only, and a dead mate isn't company", () => {
  const [a, b] = mine([round([["e1", "me", 5]]), round([["e1", "m1", 1, [0, 0]], ["e1", "me", 5, [300, 300], { m2: FAR }]])]).deaths;
  expect(kinds(a)).toEqual(["first", "noDamage", "alone"]);
  expect(b!.silly).toEqual([{ kind: "noDamage" }, { kind: "alone", nearest: 12304 }, { kind: "sameSpot", round: 1 }]);
  const twice = mine([round([["e1", "me", 5, [0, 0], { m1: [10, 0] }], ["e1", "me", 90, [0, 0], { m1: [10, 0] }]])]).deaths; // revived, killed again
  expect(twice.map((d) => d.silly)).toEqual([undefined, undefined]);
});

test("a Sentinel alone is doing the job: they need the other three", () => {
  expect(mine([round([["e1", "me", 5]])], "Sentinel").deaths[0]!.silly).toBeUndefined();
  const base = { first: true, dealt: 0, nearest: 9000, at: [0, 0] as Point, round: 4, earlier: [{ round: 2, at: [0, 0] as Point }] };
  expect(sillyReasons(base, "Sentinel")?.map((r) => r.kind)).toEqual(["first", "noDamage", "sameSpot"]);
  expect(sillyReasons({ ...base, nearest: null, earlier: [] }, "Duelist")).toBeNull(); // places unknown isn't "nobody near"
});

test("clutches: the last one alive, against how many, and only a won round", () => {
  const last: Kill[] = [["e1", "m1", 1], ["e1", "m2", 2], ["me", "e1", 3], ["me", "e2", 4]];
  expect(mine([round(last, {}, "Blue"), round(last, {}, "Red"), round([...last, ["e3", "me", 5]], {}, "Blue")]).clutches).toEqual([{ round: 1, against: 3 }, { round: 3, against: 3 }]);
  expect(mine([round([["e1", "me", 1], ["e1", "m1", 2], ["e1", "m2", 3]], {}, "Blue")]).clutches).toEqual([]);
});

test("bullets landed: by place, shotguns apart, and hits without a kill", () => {
  const e = mine([round([["me", "e1", 1]], { hits: [1, 2, 0] }), round([], { hits: [0, 3, 2] }), round([], { hits: [2, 9, 1], weapon: "Judge" }), round([], {}), round([], { hits: [5, 5, 5], away: true })]);
  expect(bullets(e)).toEqual({ rounds: 3, head: 1, body: 5, legs: 2, shotgunRounds: 1, shotgunHits: 12, noKill: 2 });
  const text = playerLines(e).join("\n");
  expect(text).toBe("🎯 2.7 hits a round · head 13% · body 63% · legs 25% · 2 rounds hit someone, killed nobody · 1 shotgun rounds not counted");
  expect(text).not.toMatch(/accura|fired|shots/i);
});

const henrik = () => ({
  metadata: { match_id: "aaaaaaaa-0000-0000-0000-000000000001", is_completed: true, map: { id: "map-1", name: "Ascent" }, queue: { id: "competitive" }, started_at: "2026-12-24T10:00:00.000Z" },
  teams: [{ team_id: "Blue", won: false, rounds: { won: 0 } }, { team_id: "Red", won: true, rounds: { won: 1 } }],
  players: [["me", "Blue"], ["m1", "Blue"], ["stranger", "Red"]].map(([puuid, team_id]) => ({ puuid, team_id, name: puuid, tag: "1", agent: { id: "a" }, stats: { score: 1 } })),
  rounds: [{ winning_team: "Red", winning_team_role: "Defender", stats: [{ player: { puuid: "me" }, stats: {}, economy: { weapon: { name: "Vandal" } }, damage_events: [{ player: { puuid: "stranger" }, damage: 30, headshots: 0, bodyshots: 1, legshots: 0 }, { player: { puuid: "me" }, damage: 50, headshots: 0, bodyshots: 1, legshots: 0 }] }] }],
  kills: [{ round: 0, time_in_round_in_ms: 9, killer: { puuid: "stranger" }, victim: { puuid: "me" }, location: { x: 10, y: 20 }, player_locations: [{ player: { puuid: "m1" }, location: { x: 13, y: 24 } }, { player: { puuid: "stranger" }, location: { x: 1, y: 1 } }] }],
});
const nameOf = { agent: () => "Jett", role: () => "Duelist", map: "Ascent" };

test("from HenrikDev: sides, damage to enemies only, places; and nothing kept names anyone else", () => {
  const recap = recapFromHenrikMatch(henrik())!;
  const kept = matchEvents(recap, ["me"], nameOf)!;
  expect(kept.players.me!.rounds).toEqual([{ round: 1, side: "attack", won: false, hits: [0, 1, 0], dealt: 30, weapon: "Vandal", hitWho: 1, kills: 0 }]);
  expect(kept.players.me!.deaths).toEqual([{ round: 1, at: [10, 20], side: "attack", traded: false, nearest: 5 }]);
  expect(JSON.stringify(kept)).not.toMatch(/stranger|m1/);
  expect(matchEvents(recap, ["nobody"], nameOf)).toBeNull();
  expect(matchEvents({ ...recap, roundLog: undefined }, ["me"], nameOf)).toBeNull();
  expect(roundText({ ...recap, roundLog: undefined }, ["me"], null)).toBeUndefined();
  expect(roundText(recap, ["me"], null)).toContain("**me**");
  expect(roundText(recap, [], null)).toBeUndefined();
});

test("the lines name the reasons, with the rounds played, three at most", () => {
  const e = mine(Array.from({ length: 5 }, () => round([["e1", "me", 5]])));
  expect(playerLines(e)).toEqual([
    "🤡 5 silly peeks in 5 rounds: **R1** first to die, 0 damage, nobody near · **R2** first to die, 0 damage, nobody near, same corner as R1 · **R3** first to die, 0 damage, nobody near, same corner as R1 · and 2 more",
  ]);
});

test("the spot someone dies in most: from ten deaths up, and three in one place", () => {
  const at = (n: number, p: Point) => Array.from({ length: n }, (_, i) => ({ at: [p[0] + i * 10, p[1]] as Point }));
  const spread = Array.from({ length: 7 }, (_, i) => ({ at: [i * 5000, 9000] as Point }));
  expect(repeatedSpot([...at(4, [0, 0]), ...spread])).toEqual({ at: [15, 0], count: 4 });
  expect(repeatedSpot(at(9, [0, 0]))).toBeNull();
  expect(repeatedSpot([...at(2, [0, 0]), ...spread, ...at(2, [0, 50_000])])).toBeNull();
});

const MINIMAP = { url: "https://media.valorant-api.com/x.png", xMultiplier: 0.00007, yMultiplier: -0.00007, xAdd: 0.813895, yAdd: 0.573242 };
const death = (at: Point, silly = false): Death => ({ round: 1, at, side: "attack", traded: false, nearest: null, ...(silly ? { silly: [{ kind: "first" }, { kind: "noDamage" }, { kind: "alone", nearest: 1 }] } : {}) });

test("the map: axes swapped as the game has them, a dot per death, another shape for a silly one, a circle only with enough", () => {
  const [x, y] = onMinimap(MINIMAP, [2000, -5000]);
  expect([Math.round(x), Math.round(y)]).toEqual([297, 277]);
  const few = panelSvg({ minimap: MINIMAP, image: null }, [death([0, 0]), death([9, 9], true)]);
  expect(few.match(/<circle/g)).toHaveLength(1);
  expect(few.match(/<path/g)).toHaveLength(2); // a cross and its outline
  expect(few).not.toContain("stroke-dasharray");
  expect(panelSvg({ minimap: MINIMAP, image: null }, Array.from({ length: 10 }, () => death([0, 0])))).toContain("stroke-dasharray");
});

// ---------- kept on disk ----------

let dir: string;
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), "drip-events-"))));
afterEach(() => rm(dir, { recursive: true, force: true }));
const player = (deaths: Death[] = []): PlayerEvents => ({ agent: "Jett", role: "Duelist", deaths, kills: [], rounds: [{ round: 1, side: "attack", won: true, hits: [0, 0, 0], dealt: 0, weapon: null, hitWho: 0, kills: 0 }], clutches: [] });
const kept = (n: number, players: Record<string, PlayerEvents>, map = "Ascent"): MatchEvents => ({ v: 1, matchId: `aaaaaaaa-0000-0000-0000-${String(n).padStart(12, "0")}`, at: `2026-12-${10 + n}T00:00:00.000Z`, queue: "competitive", map, mapId: "map-1", players });

test("the store: a file per match, players merged, a broken file skipped, no odd file names", async () => {
  await writeFile(join(dir, "broken.json"), "{");
  const store = createEventStore(join(dir, "events"));
  await Promise.all([store.save(kept(1, { me: player() })), store.save(kept(1, { mate: player() })), store.save(kept(2, { me: player([death([1, 1])]) }))]);
  const again = createEventStore(join(dir, "events"));
  expect((await again.of("me")).map((m) => m.at.slice(8, 10))).toEqual(["12", "11"]);
  expect(await again.of("mate")).toHaveLength(1);
  expect(await readdir(join(dir, "events"))).toHaveLength(2);
  expect(JSON.stringify((await again.of("me"))[1])).not.toContain("mate");
  await expect(store.save({ ...kept(1, {}), matchId: "../../state" })).rejects.toThrow();
  expect((await createEventStore(dir).ids()).size).toBe(0);
  expect(await readFile(join(dir, "broken.json"), "utf8")).toBe("{");
});

test("older matches: newest first, only logged players who still have recaps on, each asked for once", async () => {
  const events = createEventStore(join(dir, "events"));
  await events.save(kept(9, { me: player() }));
  const row = (n: number, puuid: string, queue = "competitive") => ({ matchId: kept(n, {}).matchId, at: kept(n, {}).at, queue, puuid }) as never;
  const asked: string[] = [];
  const filled: string[][] = [];
  const step = createEventFill({
    rows: async () => [row(1, "me"), row(3, "me"), row(3, "off"), row(4, "me", "deathmatch"), row(5, "off"), row(2, "me"), row(9, "me")],
    events, on: () => new Set(["me"]),
    match: async (id) => { asked.push(id.slice(-1)); if (id.endsWith("2")) throw new Error("down"); return { matchId: id } as never; },
    read: (r, puuids) => kept(Number(r.matchId.slice(-1)), Object.fromEntries(puuids.map((p) => [p, player()]))),
    fillLog: async (_r, puuids) => void filled.push([...puuids]),
  });
  while (await step());
  expect(asked).toEqual(["3", "2", "1"]);
  expect(filled).toEqual([["me"], ["me"]]);
  expect(await step()).toBe(false);
  expect(asked).toHaveLength(3);
});

// ---------- /deaths ----------

function deaths(events: Pick<EventStore, "of">) {
  const roster: Roster = {};
  turnOn(roster, "1", { kind: "member", puuid: "me" }, "Me_#1");
  turnOff(roster, "2", { kind: "member", puuid: "quiet" }, "Quiet#1");
  const drawn: any[] = [];
  const x = createDeathCommands({ roster: () => roster, events: events as EventStore, names: () => ({ maps: {}, agents: {}, ranks: {}, minimaps: { "map-1": MINIMAP } }), userName: (id) => (id === "1" ? "me.discord" : "quiet"), render: async (i) => (drawn.push(i), new Uint8Array([1])), image: async () => null });
  const run = async (options: Record<string, string>, user = "1") => {
    let said: any;
    await x.command({ user: { id: user }, options: { getString: (n) => options[n] ?? null }, deferReply: async () => {}, editReply: async (r) => void (said = r) });
    return said;
  };
  return { ...x, run, drawn };
}

test("/deaths: for people with recaps on only; one map, one side or both; pings nobody", async () => {
  const d = [death([0, 0], true), { ...death([5, 5]), side: "defence" as const }];
  const store = createEventStore(join(dir, "events"));
  await store.save(kept(1, { me: player(d), quiet: player(d) }));
  await store.save(kept(2, { me: player([death([1, 1])]) }));
  await store.save(kept(3, { me: player([death([1, 1])]) }, "Bind"));
  const x = deaths(store);
  const reply = await x.run({ map: "ascent" });
  expect(x.drawn[0]).toMatchObject({ map: "Ascent", matches: 2, rounds: { attack: 2, defence: 0 }, side: null });
  expect(x.drawn[0].deaths).toHaveLength(3);
  expect(reply.files[0].description).toContain("3 deaths in 2 rounds, 1 silly");
  expect(reply.allowedMentions).toEqual({ parse: [] });
  await x.run({ map: "Ascent", side: "defence" });
  expect(x.drawn[1].deaths).toHaveLength(1);
  expect((await x.run({ map: "Ascent", player: "user:2" })).content).toContain("doesn't have recaps on");
  expect((await x.run({ map: "Ascent", player: "quiet" })).content).toContain("doesn't have recaps on");
  expect((await x.run({ map: "Ascent" }, "2")).content).toContain("only for people with recaps on");
  expect((await x.run({ map: "Lotus" })).content).toContain("No deaths on record");
  expect(x.drawn).toHaveLength(2);
  expect(await x.choices({ name: "map", value: "" }, null, "1")).toEqual([{ name: "Ascent (2)", value: "Ascent" }, { name: "Bind (1)", value: "Bind" }]);
  expect(await x.choices({ name: "map", value: "" }, "user:2", "1")).toEqual([]);
  expect((await x.choices({ name: "player", value: "" }, null, "2")).map((c) => c.value)).toEqual(["user:1"]);
});
