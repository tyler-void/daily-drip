import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backupFile, createMatchLog, type MatchRow, publicRow, rowsOf } from "../src/matchLog.ts";
import type { MatchRecap, RecapPlayer } from "../src/recap.ts";

const names = { maps: {}, agents: { a1: "Jett", a2: "Omen" }, ranks: {} };
const player = (puuid: string, agentId: string, acs: number, perf: number | null, tier: number): RecapPlayer => ({ puuid, riotName: `${puuid}#1`, teamId: puuid === "enemy" ? "Red" : "Blue", partyId: null, agentId, tier, kills: 20, deaths: 10, assists: 5, acs, perf, adr: 160, hsPercent: 25, kast: 75, firstKills: 3, firstDeaths: 2 });
const match = (matchId: string, perf: number | null = 200): MatchRecap => ({
  matchId, mapId: "m", mapName: "Ascent", queue: "competitive", startedAt: "2026-12-24T10:00:00.000Z", lengthMinutes: 35, completed: true, rounds: 24,
  teams: [{ teamId: "Blue", won: true, roundsWon: 13 }, { teamId: "Red", won: false, roundsWon: 11 }],
  players: [player("me", "a1", 250, perf, 12), player("stranger", "a2", 150, perf && perf + 50, 0), player("enemy", "a2", 200, perf, 14)],
});
const OLD: Partial<MatchRow> = { matchId: "old", at: "2026-12-05T10:00:00.000Z", queue: "competitive", map: "Bind", puuid: "me", riotName: "me#1", agent: "Jett", result: "loss", kills: 1, deaths: 2, assists: 3, acs: 99, adr: 50, hs: 10, rounds: 20 };
const ME = new Set(["me"]);

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "drip-log-"));
  file = join(dir, "matches.jsonl");
});
afterEach(() => rm(dir, { recursive: true, force: true }));
const lines = async (path = file) => (await readFile(path, "utf8")).trim().split("\n");

test("version 2 rows: role, scores, lobby averages, and nothing that names a stranger", async () => {
  const log = createMatchLog(file);
  await log.add(match("m1"), ME, names, { discordIds: { me: "42" } });
  const [row] = (await lines()).map((l) => JSON.parse(l));
  expect(row).toMatchObject({ v: 2, role: "Duelist", perf: 200, kast: 75, fk: 3, fd: 2, tier: 12, rrAfter: null, discordUserId: "42" });
  expect(row.lobby).toEqual({ acs: 200, perf: 216.7, tier: 13, roles: { Duelist: { n: 1, acs: 250, perf: 200 }, Controller: { n: 2, acs: 175, perf: 225 } } });
  expect(await readFile(file, "utf8")).not.toMatch(/stranger|enemy/);
});

test("a match seen again fills gaps, RR included, and never overwrites", async () => {
  const log = createMatchLog(file);
  await log.add(match("m1", null), ME, names);
  await log.add({ ...match("m1"), players: match("m1").players.map((p) => ({ ...p, acs: 1 })) }, ME, names, { rrAfter: { me: 45 }, discordIds: { me: "42" } });
  const rows = (await lines()).map((l) => JSON.parse(l));
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ acs: 250, perf: 200, rrAfter: 45, discordUserId: "42", lobby: { perf: 216.7 } });
  await log.add(match("m1"), ME, names, { rrAfter: { me: 99 } });
  expect((await log.rows())[0]!.rrAfter).toBe(45);
});

test("the version 1 file is backed up once, its rows stay, and so do lines that can't be read", async () => {
  const before = `${JSON.stringify(OLD)}\n{"half a li\n`;
  await writeFile(file, before);
  const log = createMatchLog(file);
  await log.add(match("m1"), ME, names);
  await log.add(match("m2"), ME, names);
  expect(await readFile(backupFile(file), "utf8")).toBe(before);
  const now = await lines();
  expect(now).toHaveLength(4);
  expect(JSON.parse(now[0]!)).toEqual(OLD);
  expect(now.at(-1)).toBe('{"half a li');
  expect((await readdir(dir)).sort()).toEqual(["matches.jsonl", "matches.v1.jsonl"]); // no temp files left
});

test("a file that can't be read stops the write instead of being replaced by one match", async () => {
  await mkdir(file); // reading it fails, but not with "no such file"
  const log = createMatchLog(file);
  await expect(log.add(match("m1"), ME, names)).rejects.toThrow();
  expect(await readdir(dir)).toEqual(["matches.jsonl"]);
  // Once it can be read again, the log carries on.
  await rm(file, { recursive: true });
  await writeFile(file, `${JSON.stringify(OLD)}\n`);
  await log.add(match("m1"), ME, names);
  expect(await lines()).toHaveLength(2);
});

test("a line added by hand while the bot runs survives the next match, and a broken-off backup isn't trusted", async () => {
  await writeFile(file, `${JSON.stringify(OLD)}\n`);
  await writeFile(`${backupFile(file)}.tmp`, "half a ba"); // a crash during an earlier try
  const log = createMatchLog(file);
  expect(await log.rows()).toHaveLength(1);
  await writeFile(file, `${JSON.stringify(OLD)}\n${JSON.stringify({ ...OLD, matchId: "by hand" })}\n`);
  await log.add(match("m1"), ME, names);
  expect((await lines()).map((l) => JSON.parse(l).matchId)).toEqual(["old", "by hand", "m1"]);
  expect(await readFile(backupFile(file), "utf8")).toContain("by hand");
  expect((await stat(file)).mode & 0o777).toBe(0o644); // the other bot's copier reads it
});

test("matches that end together are all kept", async () => {
  const log = createMatchLog(file);
  await Promise.all(Array.from({ length: 12 }, (_, i) => log.add(match(`m${i}`), ME, names)));
  expect(await lines()).toHaveLength(12);
  expect(log.profileOf("me")).toMatchObject({ matches: 12, main: "Duelist" });
});

test("the web page's rows are a fixed list of fields", () => {
  const [row] = rowsOf(match("m1"), ME, names, { discordIds: { me: "42" } });
  expect(Object.keys(publicRow({ ...row!, secret: 1 } as never)).sort()).toEqual(["acs", "adr", "agent", "assists", "at", "deaths", "hs", "kills", "map", "matchId", "puuid", "queue", "result", "riotName", "rounds"]);
});
