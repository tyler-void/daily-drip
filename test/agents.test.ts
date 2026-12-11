import { describe, expect, test } from "bun:test";
import { agentBoard, statsOf } from "../src/agents.ts";
import type { CatalogNames } from "../src/catalog.ts";
import type { MatchRow } from "../src/matchLog.ts";

const JETT = "add6443a-41bd-e414-f6ad-e58d267f4e95";
const SAGE = "569fdd95-4d10-43ab-ca70-79becc718b46";
const NEON = "bb2a4828-46eb-8cd1-e765-15848195d751";
const OMEN = "8e253930-4c05-31dd-1b6c-968525494517";
const names: CatalogNames = {
  maps: {},
  ranks: {},
  agents: { [JETT]: "Jett", [SAGE]: "Sage", [NEON]: "Neon", [OMEN]: "Omen" },
  agentIcons: { [NEON]: "https://media.valorant-api.com/agents/neon/displayicon.png" },
  agentLooks: { [NEON]: { role: "Duelist", roleIcon: null, colors: ["413476", "0f1923"] } },
};
const ME = "me-puuid";
let n = 0;
const row = (agent: string, result: MatchRow["result"], map = "Ascent", puuid = ME, k = 20, d = 10): MatchRow => ({
  matchId: `m${n}`, at: `2026-12-0${(n++ % 9) + 1}T10:00:00Z`, queue: "competitive", map, puuid, riotName: null, agent, result, kills: k, deaths: d, assists: 5, acs: 250, adr: 150, hs: 25, rounds: 24,
});

describe("statsOf", () => {
  test("nothing played is null", () => expect(statsOf([])).toBeNull());
  test("sums, rates and the best map", () => {
    const s = statsOf([row("Neon", "win", "Ascent"), row("Neon", "win", "Ascent"), row("Neon", "loss", "Bind"), row("Neon", "loss", "Bind")])!;
    expect(s.games).toBe(4);
    expect(s.winRate).toBe(0.5);
    expect(s.kd).toBe(2);
    expect(s.acs).toBe(250);
    expect(s.bestMap).toEqual({ name: "Ascent", games: 2, winRate: 1 });
    expect(s.form).toHaveLength(4);
  });
});

describe("agentBoard", () => {
  test("owned agents plus the starters, most played first; others are left out", () => {
    const rows = [row("Neon", "win"), row("Neon", "loss"), row("Jett", "win"), row("Omen", "win", "Ascent", "someone-else")];
    const board = agentBoard(names, [NEON.toUpperCase()], rows, ME);
    expect(board.agents.map((a) => a.name)).toEqual(["Neon", "Jett", "Sage"]);
    expect(board.top).toBe(NEON);
    expect(board.ownedKnown).toBe(true);
    const neon = board.agents[0]!;
    expect(neon.role).toBe("Duelist");
    expect(neon.colors).toEqual(["413476", "0f1923"]);
    expect(neon.portrait).toBe(`https://media.valorant-api.com/agents/${NEON}/fullportrait.png`);
    expect(neon.stats?.games).toBe(2);
  });
  test("without Riot's list: starters and agents played", () => {
    const board = agentBoard(names, undefined, [row("Omen", "win")], ME);
    expect(board.agents.map((a) => a.name)).toEqual(["Omen", "Jett", "Sage"]);
    expect(board.ownedKnown).toBe(false);
  });
  test("no matches: no top agent", () => {
    expect(agentBoard(names, [NEON], [], ME).top).toBeNull();
  });
});
