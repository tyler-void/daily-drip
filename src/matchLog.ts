// The match log: one line per tracked player per recapped match, kept for the web page's stats, the
// role profiles and, later, form (Match Recap Spec: Match log). Only players on the recap roster are
// written; of the rest of the lobby, only averages. JSON lines in the data folder, read whole (it
// stays small: a few friends' matches).
//
// A match seen again fills what its rows lacked (an RR change that came late, fields an older version
// didn't write) and never overwrites what they had. The file is rewritten through a temp file, and a
// file that can't be read stops the write: treating it as empty would erase everyone's history.

import { copyFile, readFile, rename, stat } from "node:fs/promises";
import type { CatalogNames } from "./catalog.ts";
import { errorCode, writeFileAtomic } from "./files.ts";
import type { MatchRecap, RecapPlayer } from "./recap.ts";
import { type RoleProfile, roleOf, roleProfile } from "./roles.ts";

/** Averages over the ten players, never a name or PUUID: the measuring stick for form. */
export interface LobbyAverages {
  acs: number | null;
  perf: number | null;
  tier: number | null;
  roles: Record<string, { n: number; acs: number | null; perf: number | null }>;
}

export interface MatchRow {
  matchId: string;
  at: string;
  queue: string;
  map: string;
  puuid: string;
  riotName: string | null;
  agent: string;
  /** "win" | "loss" | "draw" for the player's team. */
  result: "win" | "loss" | "draw";
  kills: number | null;
  deaths: number | null;
  assists: number | null;
  acs: number | null;
  adr: number | null;
  hs: number | null;
  rounds: number;
  // Version 2 (rows written before it lack these):
  v?: 2;
  /** The agent's role when the match was played: a later rework doesn't rewrite history. */
  role?: string | null;
  perf?: number | null;
  kast?: number | null;
  fk?: number | null;
  fd?: number | null;
  tier?: number | null;
  /** Rank rating after the match, once Riot has published it. */
  rrAfter?: number | null;
  /** Whose account it is, for the server's other bot. Never sent to the web page (publicRow). */
  discordUserId?: string | null;
  lobby?: LobbyAverages | null;
}

/** What the web page gets: exactly these fields, whatever the log gains later. */
export function publicRow(r: MatchRow) {
  const { matchId, at, queue, map, puuid, riotName, agent, result, kills, deaths, assists, acs, adr, hs, rounds } = r;
  return { matchId, at, queue, map, puuid, riotName, agent, result, kills, deaths, assists, acs, adr, hs, rounds };
}

export interface LogContext {
  /** Tracked players' Discord IDs, by PUUID. */
  discordIds?: Record<string, string>;
  /** RR after the match by PUUID, for those already known. */
  rrAfter?: Record<string, number>;
}

function mean(values: (number | null | undefined)[]): number | null {
  const v = values.filter((x): x is number => typeof x === "number");
  return v.length ? Math.round((10 * v.reduce((a, b) => a + b, 0)) / v.length) / 10 : null;
}

function lobbyOf(recap: MatchRecap, names: CatalogNames | null): LobbyAverages {
  const byRole = new Map<string, RecapPlayer[]>();
  for (const p of recap.players) {
    const role = roleOf(p, names);
    if (role) byRole.set(role, [...(byRole.get(role) ?? []), p]);
  }
  const averages = (ps: RecapPlayer[]) => ({ acs: mean(ps.map((p) => p.acs)), perf: mean(ps.map((p) => p.perf)) });
  return {
    ...averages(recap.players),
    tier: mean(recap.players.map((p) => p.tier || null)), // 0 is unranked, not a very low rank
    roles: Object.fromEntries([...byRole].map(([role, ps]) => [role, { n: ps.length, ...averages(ps) }])),
  };
}

/** The rows a recap adds: one per tracked player. Pure. */
export function rowsOf(recap: MatchRecap, tracked: Set<string>, names: CatalogNames | null, context: LogContext = {}): MatchRow[] {
  const map = recap.mapName ?? names?.maps[recap.mapId] ?? names?.maps[recap.mapId.toLowerCase()] ?? recap.mapId;
  const lobby = lobbyOf(recap, names);
  return recap.players
    .filter((p) => tracked.has(p.puuid))
    .map((p) => {
      const team = recap.teams.find((t) => t.teamId === p.teamId);
      const other = recap.teams.find((t) => t.teamId !== p.teamId);
      const result = team && other && team.roundsWon === other.roundsWon ? "draw" : team?.won ? "win" : "loss";
      return {
        matchId: recap.matchId,
        at: recap.startedAt,
        queue: recap.queue,
        map,
        puuid: p.puuid,
        riotName: p.riotName,
        agent: names?.agents[p.agentId] ?? names?.agents[p.agentId.toLowerCase()] ?? "?",
        result,
        kills: p.kills,
        deaths: p.deaths,
        assists: p.assists,
        acs: p.acs,
        adr: p.adr,
        hs: p.hsPercent,
        rounds: recap.rounds,
        v: 2,
        role: roleOf(p, names),
        perf: p.perf ?? null,
        kast: p.kast ?? null,
        fk: p.firstKills ?? null,
        fd: p.firstDeaths ?? null,
        tier: p.tier || null,
        rrAfter: context.rrAfter?.[p.puuid] ?? null,
        discordUserId: context.discordIds?.[p.puuid] ?? null,
        lobby,
      };
    });
}

/** `old` with its gaps filled from `next`; null when there was nothing to fill. */
export function fillRow(old: MatchRow, next: MatchRow): MatchRow | null {
  const out: Record<string, unknown> = { ...old };
  let filled = false;
  const fill = (key: string, value: unknown) => {
    if (value === null || value === undefined) return;
    out[key] = value;
    filled = true;
  };
  for (const [key, value] of Object.entries(next)) if (out[key] === null || out[key] === undefined) fill(key, value);
  // The lobby's scores can come later than the lobby itself.
  if (old.lobby && old.lobby.perf === null && next.lobby && next.lobby.perf !== null) fill("lobby", next.lobby);
  return filled ? (out as unknown as MatchRow) : null;
}

export interface MatchLog {
  /** Writes a recap's rows, or fills the gaps in the ones already there. */
  add(recap: MatchRecap, tracked: Set<string>, names: CatalogNames | null, context?: LogContext): Promise<void>;
  rows(): Promise<MatchRow[]>;
  /** A player's usual role, from the rows read so far; null before the log has been read. */
  profileOf(puuid: string): RoleProfile | null;
}

/** The backup of the log as it was before version 2 first rewrote it. */
export const backupFile = (file: string) => file.replace(/(\.jsonl)?$/, ".v1$1");

export function createMatchLog(file: string): MatchLog {
  let cache: { rows: MatchRow[]; unread: string[] } | null = null;
  /** The rows as last read, while the file is being read again. */
  let known: MatchRow[] | null = null;
  let last: Promise<unknown> = Promise.resolve();

  async function load() {
    if (cache) return cache;
    let text = "";
    try {
      text = await readFile(file, "utf8");
    } catch (err) {
      if (errorCode(err) !== "ENOENT") throw err; // unreadable isn't empty
    }
    const rows: MatchRow[] = [];
    const unread: string[] = []; // kept as they are when the file is rewritten
    for (const line of text.split("\n").filter(Boolean)) {
      try {
        rows.push(JSON.parse(line) as MatchRow);
      } catch {
        unread.push(line);
      }
    }
    cache = { rows, unread };
    known = rows;
    return cache;
  }

  async function add(recap: MatchRecap, tracked: Set<string>, names: CatalogNames | null, context?: LogContext) {
    cache = null; // read again: a line someone added to the file since must survive the rewrite
    const have = await load();
    const rows = [...have.rows];
    let changed = false;
    for (const next of rowsOf(recap, tracked, names, context)) {
      const at = rows.findIndex((r) => r.matchId === next.matchId && r.puuid === next.puuid);
      if (at === -1) rows.push(next);
      else {
        const filled = fillRow(rows[at] as MatchRow, next);
        if (!filled) continue;
        rows[at] = filled;
      }
      changed = true;
    }
    if (!changed) return;
    if (have.rows.some((r) => !r.v)) {
      const backup = backupFile(file);
      const exists = await stat(backup).then(() => true, (err: unknown) => {
        if (errorCode(err) === "ENOENT") return false;
        throw err; // no backup, no rewrite
      });
      if (!exists) {
        await copyFile(file, `${backup}.tmp`); // under its real name only once it's whole
        await rename(`${backup}.tmp`, backup);
      }
    }
    await writeFileAtomic(file, `${[...rows.map((r) => JSON.stringify(r)), ...have.unread].join("\n")}\n`, 0o644);
    cache = { rows, unread: have.unread };
    known = rows;
  }

  return {
    async rows() {
      return (await load()).rows;
    },
    // One at a time: two matches ending together would each write a file without the other's rows.
    add(...args) {
      const next = last.then(() => add(...args));
      last = next.catch(() => {});
      return next;
    },
    profileOf: (puuid) => (known ? roleProfile(known, puuid) : null),
  };
}
