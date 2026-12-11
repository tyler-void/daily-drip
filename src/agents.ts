// The web page's agents dashboard: the agents a player owns, with their own numbers from the match log.
// Pure; src/web.ts serves it at /api/agents.

import type { CatalogNames } from "./catalog.ts";
import type { MatchRow } from "./matchLog.ts";

const MEDIA = "https://media.valorant-api.com/";
/** Every account has these from the start; Riot's owned-items list may leave them out. */
const STARTERS = new Set(["brimstone", "jett", "phoenix", "sage", "sova"]);

export interface AgentStats {
  games: number;
  wins: number;
  /** 0..1 */
  winRate: number;
  kills: number;
  deaths: number;
  assists: number;
  /** Kills per death (deaths at least 1). */
  kd: number;
  acs: number | null;
  adr: number | null;
  hs: number | null;
  /** The map with the best win rate over 2 or more games. */
  bestMap: { name: string; games: number; winRate: number } | null;
  /** Up to the last 10 results, oldest first. */
  form: ("w" | "l" | "d")[];
}

export interface BoardAgent {
  id: string;
  name: string;
  role: string | null;
  roleIcon: string | null;
  icon: string | null;
  portrait: string;
  background: string;
  /** "rrggbb", valorant-api's gradient for this agent; empty if unknown. */
  colors: string[];
  stats: AgentStats | null;
  /** Riot's agent mastery (Patch 13.06): this Act's level, last Act's, and the lifetime level; null if unknown. */
  mastery: { act: number | null; prevAct: number | null; life: number | null } | null;
}

export interface AgentBoard {
  /** Owned agents, most played first. */
  agents: BoardAgent[];
  /** The most played owned agent, or null with no matches. */
  top: string | null;
  /** False when Riot's owned-agents list wasn't read: the list is then the starters and the agents played. */
  ownedKnown: boolean;
}

const mean = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => typeof x === "number");
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
};

export function statsOf(rows: MatchRow[]): AgentStats | null {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => a.at.localeCompare(b.at));
  const wins = rows.filter((r) => r.result === "win").length;
  const sum = (k: "kills" | "deaths" | "assists") => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const maps = new Map<string, { games: number; wins: number }>();
  for (const r of rows) {
    const m = maps.get(r.map) ?? { games: 0, wins: 0 };
    m.games++;
    if (r.result === "win") m.wins++;
    maps.set(r.map, m);
  }
  const best = [...maps].filter(([, m]) => m.games >= 2).sort(([, a], [, b]) => b.wins / b.games - a.wins / a.games || b.games - a.games)[0];
  const kills = sum("kills");
  const deaths = sum("deaths");
  return {
    games: rows.length,
    wins,
    winRate: wins / rows.length,
    kills,
    deaths,
    assists: sum("assists"),
    kd: kills / Math.max(1, deaths),
    acs: mean(rows.map((r) => r.acs)),
    adr: mean(rows.map((r) => r.adr)),
    hs: mean(rows.map((r) => r.hs)),
    bestMap: best ? { name: best[0], games: best[1].games, winRate: best[1].wins / best[1].games } : null,
    form: sorted.slice(-10).map((r) => (r.result === "win" ? "w" : r.result === "loss" ? "l" : "d")),
  };
}

/** The dashboard for one player: owned agents (from Riot, else starters + played), each with its numbers. */
export function agentBoard(
  names: CatalogNames | null | undefined,
  owned: string[] | null | undefined,
  rows: MatchRow[],
  puuid: string | null,
  mastery: Record<string, { act: number | null; prevAct: number | null; life: number | null }> | null | undefined = null,
): AgentBoard {
  const byId = names?.agents ?? {};
  const idOfName = new Map(Object.entries(byId).map(([id, name]) => [name.toLowerCase(), id]));
  const mine = puuid ? rows.filter((r) => r.puuid === puuid) : [];
  const played = new Map<string, MatchRow[]>();
  for (const r of mine) {
    const id = idOfName.get(r.agent.toLowerCase());
    if (!id) continue;
    played.set(id, [...(played.get(id) ?? []), r]);
  }
  const ids = new Set<string>();
  for (const id of owned ?? []) if (byId[id.toLowerCase()]) ids.add(id.toLowerCase());
  for (const [id, name] of Object.entries(byId)) if (STARTERS.has(name.toLowerCase())) ids.add(id);
  for (const id of played.keys()) ids.add(id);
  const agents = [...ids].map((id): BoardAgent => {
    const look = names?.agentLooks?.[id];
    return {
      id,
      name: byId[id] ?? id,
      role: look?.role ?? null,
      roleIcon: look?.roleIcon ?? null,
      icon: names?.agentIcons?.[id] ?? null,
      portrait: `${MEDIA}agents/${id}/fullportrait.png`,
      background: `${MEDIA}agents/${id}/background.png`,
      colors: look?.colors ?? [],
      stats: statsOf(played.get(id) ?? []),
      mastery: mastery?.[id] ?? null,
    };
  });
  agents.sort((a, b) => (b.stats?.games ?? 0) - (a.stats?.games ?? 0) || (b.stats?.winRate ?? 0) - (a.stats?.winRate ?? 0) || a.name.localeCompare(b.name));
  return { agents, top: agents[0]?.stats ? agents[0].id : null, ownedKnown: Array.isArray(owned) };
}
