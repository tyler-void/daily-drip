import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDeathCommands } from "../src/deathCommands.ts";
import { createEventFill } from "../src/eventFill.ts";
import { bullets, createEventStore, type Death, type EventStore, eventsOf, type MatchEvents, matchEvents, placeNear, type PlayerEvents, type Point, repeatedSpot, type RoundLog, sillyReasons } from "../src/events.ts";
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
  // Unless a test says who stood where: the mates still alive, far away.
  kills: rounds.flatMap((r, i) => r.kills.map(([killer, victim, time, at = [0, 0], where], n) => ({
    round: i, time, killer, victim, at,
    where: where ?? Object.fromEntries(["m1", "m2"].filter((m) => m !== victim && !r.kills.slice(0, n).some((k) => k[1] === m)).map((m) => [m, FAR])),
  }))),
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

test("a revived mate is company again, and a mate who died isn't, whatever the data lists for them later", () => {
  const near: Point = [100, 0];
  expect(mine([round([["e1", "m1", 1], ["e1", "me", 5, [0, 0], { m1: near, m2: FAR }]])]).deaths[0]).toMatchObject({ nearest: 100 });
  const [d] = mine([round([["e1", "m1", 1, near], ["e1", "me", 5]])]).deaths;
  expect(d!.nearest).toBe(12728); // m2 only
});

test("a fall or their own spike is no trade", () => {
  for (const killer of ["me", "m1"]) expect(mine([round([[killer, "me", 5], ["m2", killer, 6]])]).deaths[0]!.traded).toBe(false);
  expect(mine([round([["e1", "me", 5], ["m1", "e1", 6]])]).deaths[0]!.traded).toBe(true);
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
  // A mate standing there again was revived: no longer alone. A revived enemy counts again.
  expect(mine([round([["e1", "m1", 1], ["e1", "m2", 2], ["me", "e1", 3, [0, 0], { m1: FAR }]], {}, "Blue")]).clutches).toEqual([]);
  expect(mine([round([["m1", "e1", 1], ["e2", "m1", 2], ["e2", "m2", 3], ["me", "e2", 4, [0, 0], { e1: FAR }], ["me", "e3", 5, [0, 0], { e1: FAR }]], {}, "Blue")]).clutches).toEqual([{ round: 1, against: 2 }]);
});

test("bullets landed: by place, shotguns apart, and hits without a kill", () => {
  const e = mine([round([["me", "e1", 1]], { hits: [1, 2, 0] }), round([], { hits: [0, 3, 2] }), round([], { hits: [2, 9, 1], weapon: "Judge" }), round([], {}), round([], { hits: [5, 5, 5], away: true })]);
  expect(bullets(e)).toEqual({ rounds: 3, head: 1, body: 5, legs: 2, shotgunRounds: 1, shotgunHits: 12, noKill: 2 });
  const text = playerLines(e).join("\n");
  expect(text).toBe("🎯 2.7 hits a round · head 13% · body 63% · legs 25% · rounds with hits and no kill: 2 · rounds with a shotgun, not counted: 1");
  expect(text).not.toMatch(/accura|fired|shots/i);
});

const henrik = () => ({
  metadata: { match_id: "aaaaaaaa-0000-0000-0000-000000000001", is_completed: true, map: { id: "map-1", name: "Ascent" }, queue: { id: "competitive" }, started_at: "2026-12-24T10:00:00.000Z" },
  teams: [{ team_id: "Blue", won: false, rounds: { won: 0 } }, { team_id: "Red", won: true, rounds: { won: 1 } }],
  players: [["me", "Blue"], ["m1", "Blue"], ["stranger", "Red"]].map(([puuid, team_id]) => ({ puuid, team_id, name: puuid, tag: "1", agent: { id: "a" }, stats: { score: 1 } })),
  rounds: [{ winning_team: "Red", winning_team_role: "Defender", plant: { player: { puuid: "me" }, site: "A", location: { x: 7, y: 8 } }, stats: [{ player: { puuid: "me" }, stats: {}, economy: { weapon: { name: "Vandal" } }, damage_events: [{ player: { puuid: "stranger" }, damage: 30, headshots: 0, bodyshots: 1, legshots: 0 }, { player: { puuid: "me" }, damage: 50, headshots: 0, bodyshots: 1, legshots: 0 }] }] }],
  kills: [{ round: 0, time_in_round_in_ms: 9, killer: { puuid: "stranger" }, victim: { puuid: "me" }, location: { x: 10, y: 20 }, player_locations: [{ player: { puuid: "m1" }, location: { x: 13, y: 24 } }, { player: { puuid: "stranger" }, location: { x: 1, y: 1 } }] }],
});
const nameOf = { agent: () => "Jett", role: () => "Duelist", map: "Ascent" };

test("from HenrikDev: sides, damage to enemies only, places; and nothing kept names anyone else", () => {
  const recap = recapFromHenrikMatch(henrik())!;
  const kept = matchEvents(recap, ["me"], nameOf)!;
  expect(kept.players.me!.rounds).toEqual([{ round: 1, side: "attack", won: false, hits: [0, 1, 0], dealt: 30, weapon: "Vandal", hitWho: 1, kills: 0 }]);
  expect(kept.players.me!.deaths).toEqual([{ round: 1, at: [10, 20], side: "attack", traded: false, nearest: 5 }]);
  expect(kept.players.me!.plants).toEqual([{ round: 1, at: [7, 8], site: "A" }]);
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
    "🤡 5 silly peeks in 5 rounds: **R1** first to die, 0 damage, no teammate near · **R2** first to die, 0 damage, no teammate near, same corner as R1 · **R3** first to die, 0 damage, no teammate near, same corner as R1 · and 2 more",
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
const player = (deaths: Death[] = []): PlayerEvents => ({ agent: "Jett", role: "Duelist", deaths, kills: [], rounds: [{ round: 1, side: "attack", won: true, hits: [0, 0, 0], dealt: 0, weapon: null, hitWho: 0, kills: 0 }], results: ["won"], plants: [], clutches: [] });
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
  expect((await createEventStore(dir).kept()).size).toBe(0);
  // Asked for while the first save is still being written: nothing goes missing from memory.
  const early = createEventStore(join(dir, "early"));
  await Promise.all([...Array.from({ length: 9 }, (_, n) => early.save(kept(n + 1, { me: player() }))), early.of("me"), early.kept()]);
  expect(await early.of("me")).toHaveLength(9);
  // A folder that can't be read is an error, never an empty history to write over.
  await writeFile(join(dir, "file"), "");
  await expect(createEventStore(join(dir, "file")).of("me")).rejects.toThrow();
  expect(await readFile(join(dir, "broken.json"), "utf8")).toBe("{");
});

test("older matches: newest first, only logged players who still have recaps on; one that fails waits an hour, someone new in a kept match is added", async () => {
  const events = createEventStore(join(dir, "events"));
  await events.save(kept(9, { me: player() }));
  const row = (n: number, puuid: string, queue = "competitive") => ({ matchId: kept(n, {}).matchId, at: kept(n, {}).at, queue, puuid }) as never;
  const asked: string[] = [];
  const filled: string[][] = [];
  let t = 0;
  const step = createEventFill({
    now: () => t,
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
  t = 3_600_000;
  expect(await step()).toBe(true);
  t += 3_600_000;
  expect(await step()).toBe(false); // the second wait is longer
  expect(asked.slice(3)).toEqual(["2"]);
  await events.save(kept(4, { someone: player() }));
  const second = createEventFill({ rows: async () => [row(4, "me")], events, on: () => new Set(["me"]), match: async (id) => ({ matchId: id }) as never, read: (_r, puuids) => kept(4, Object.fromEntries(puuids.map((p) => [p, player()]))), fillLog: async () => {} });
  expect(await second()).toBe(true);
  expect([...(await events.kept()).get(kept(4, {}).matchId)!].sort()).toEqual(["me", "someone"]);
});

// ---------- /deaths ----------

function deaths(events: Pick<EventStore, "of">) {
  const roster: Roster = {};
  turnOn(roster, "1", { kind: "member", puuid: "me" }, "Me_#1");
  turnOff(roster, "2", { kind: "member", puuid: "quiet" }, "Quiet#1");
  const drawn: any[] = [];
  const x = createDeathCommands({ roster: () => roster, events: events as EventStore, names: () => ({ maps: {}, agents: {}, ranks: {}, minimaps: { "map-1": { ...MINIMAP, places: [{ name: "B Boba", at: [0, 0] as Point }, { name: "A Main", at: [9000, 0] as Point }] } } }), userName: (id) => (id === "1" ? "me.discord" : "quiet"), render: async (i) => (drawn.push(i), new Uint8Array([1])), image: async () => null });
  const run = async (options: Record<string, string>, user = "1") => {
    let said: any;
    let deferred = false;
    await x.command({ user: { id: user }, options: { getString: (n) => options[n] ?? null }, deferReply: async () => void (deferred = true), editReply: async (r) => { expect(deferred).toBe(true); said = r; } });
    return said;
  };
  const press = async (customId: string, values?: string[]) => {
    let said: any;
    let updated = false;
    await x.change({ customId, values, deferUpdate: async () => void (updated = true), editReply: async (r) => void (said = r) });
    expect(updated).toBe(true);
    return said;
  };
  return { ...x, run, press, drawn, roster };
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
  expect(reply.files[0].description).toContain("deaths: 3 · rounds: 2, silly: 1");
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

test("the buttons and the menu redraw the same post, keep the rest of the choice, and stop when recaps go off", async () => {
  const store = createEventStore(join(dir, "events"));
  const d = [...Array.from({ length: 10 }, () => death([0, 0])), { ...death([5, 5]), side: "defence" as const }];
  await store.save(kept(1, { me: player(d) }));
  await store.save(kept(2, { me: player([death([1, 1])]) }, "Bind"));
  const x = deaths(store);
  const first = await x.run({ map: "Ascent" });
  expect(first.content).toBe("Attack: 10 of 10 deaths near **B Boba**"); // one death on defence says nothing about habits
  const [sides, maps] = first.components.map((r: any) => r.toJSON().components);
  expect(sides.map((b: any) => [b.custom_id, Boolean(b.disabled)])).toEqual([["dm:side:1:both:Ascent", true], ["dm:side:1:attack:Ascent", false], ["dm:side:1:defence:Ascent", false]]);
  expect(maps[0].options.map((o: any) => o.value)).toEqual(["Bind"]);
  const defence = await x.press("dm:side:1:defence:Ascent");
  expect(x.drawn.at(-1)).toMatchObject({ map: "Ascent", side: "defence" });
  expect(defence.attachments).toEqual([]);
  const menu = defence.components[1].toJSON().components[0].custom_id;
  const bind = await x.press(menu, ["Bind"]); // no deaths there on defence: words, and the way back
  expect(bind.content).toContain("No deaths on record");
  expect(bind.files).toBeUndefined();
  expect(bind.components).toHaveLength(2);
  await x.press("dm:side:1:both:Bind");
  expect(x.drawn.at(-1)).toMatchObject({ map: "Bind", side: null });
  x.roster["1"]!.enabled = false;
  expect(await x.press("dm:side:1:both:Ascent")).toBeUndefined();
  expect(await x.press("dm:side:2:both:Ascent")).toBeUndefined();
});

test("near a named place, only when it's close", () => {
  const places = [{ name: "A", at: [0, 0] as Point }, { name: "B", at: [3000, 0] as Point }];
  expect([placeNear(places, [1600, 0]), placeNear(places, [100, 0]), placeNear(places, [0, 9000]), placeNear(undefined, [0, 0])]).toEqual(["B", "A", null, null]);
});
