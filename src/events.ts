// What happened round by round, from a HenrikDev match: where people died, who was near, what they
// hit. Kept for roster players only, for the death map (/deaths), silly peeks and bullets landed.
//
// The data has positions only at the moment of a kill, hits but no shots fired, and nothing about
// what anyone saw or meant. So everything here is a count or a place, and nothing is called accuracy.

import { mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode, writeFileAtomic } from "./files.ts";
import { log } from "./log.ts";
import { type MatchRecap, TRADE_WINDOW_MS } from "./recap.ts";

export type Point = [number, number];
export type Side = "attack" | "defence";

/** A match's rounds with everyone in them, as read; never stored like this. */
export interface RoundLog {
  rounds: { attackers: string | null; winner: string | null; plant?: { by: string; at: Point | null; site: string | null } | null; stats: Record<string, { dealt: number; hits: [number, number, number]; hitWho: number; weapon: string | null; away: boolean }> }[];
  kills: { round: number; time: number; killer: string; victim: string; at: Point; where: Record<string, Point> }[];
}

/** Farther from every living teammate than this, someone is alone. Judged on 20 real flagged deaths by the owner, 2026-12-24. */
export const ALONE = 2000;
/** Dying within this of an earlier death in the match is the same spot. */
export const SAME_SPOT = 700;

export type Reason = { kind: "first" } | { kind: "noDamage" } | { kind: "alone"; nearest: number } | { kind: "sameSpot"; round: number };

export interface Death {
  /** Counted from 1. */
  round: number;
  at: Point;
  side: Side | null;
  traded: boolean;
  /** Distance to the nearest living teammate, when their places are known. */
  nearest: number | null;
  /** Why it looks like a silly peek; absent when it doesn't. */
  silly?: Reason[];
}

/** One roster player's match. The other nine are only ever "enemy" or "teammate", without a name or PUUID. */
export interface PlayerEvents {
  agent: string;
  role: string | null;
  deaths: Death[];
  kills: { round: number; at: Point; side: Side | null; by: "enemy" | "teammate" }[];
  /** Per round played: hits on head, body and legs, damage dealt, the gun, how many enemies were hit and how many killed. */
  rounds: { round: number; side: Side | null; won: boolean; hits: [number, number, number]; dealt: number; weapon: string | null; hitWho: number; kills: number }[];
  /** How every round ended for their team, away ones included; null when the data doesn't say. */
  results: ("won" | "lost" | null)[];
  /** Their spike plants; the place is null when the data doesn't say. */
  plants: { round: number; at: Point | null; site: string | null }[];
  /** Last one alive against one or more until the round was won: against how many. */
  clutches: { round: number; against: number }[];
}
export interface MatchEvents {
  v: 1;
  matchId: string;
  at: string;
  queue: string;
  map: string;
  mapId: string;
  players: Record<string, PlayerEvents>;
}

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/**
 * FR-28: a death counts as a candidate only without a kill that round, untraded, and not as the last
 * one alive. It's silly when at least three hold: first to die, no damage dealt, alone, and in a spot
 * they already died in. Sentinels hold alone by design, so "alone" never counts for them.
 */
export function sillyReasons(d: { first: boolean; dealt: number; nearest: number | null; earlier: { round: number; at: Point }[]; at: Point; round: number }, role: string | null): Reason[] | null {
  const again = d.earlier.find((e) => e.round !== d.round && distance(e.at, d.at) <= SAME_SPOT); // revived and killed again isn't a habit
  const reasons: Reason[] = [
    ...(d.first ? [{ kind: "first" } as const] : []),
    ...(d.dealt === 0 ? [{ kind: "noDamage" } as const] : []),
    ...(role !== "Sentinel" && d.nearest !== null && d.nearest > ALONE ? [{ kind: "alone", nearest: Math.round(d.nearest) } as const] : []),
    ...(again ? [{ kind: "sameSpot", round: again.round } as const] : []),
  ];
  return reasons.length >= 3 ? reasons : null;
}

/** One player's events. `teamOf` maps every PUUID in the match to a team. */
export function eventsOf(rounds: RoundLog, teamOf: Map<string, string>, puuid: string, agent: string, role: string | null): PlayerEvents {
  const team = teamOf.get(puuid);
  const mates = [...teamOf].filter(([id, t]) => t === team && id !== puuid).map(([id]) => id);
  const enemies = [...teamOf].filter(([, t]) => t !== team).map(([id]) => id);
  const out: PlayerEvents = { agent, role, deaths: [], kills: [], rounds: [], results: rounds.rounds.map((r) => (r.winner === null ? null : r.winner === team ? "won" : "lost")), plants: [], clutches: [] };
  rounds.rounds.forEach((r, i) => {
    const round = i + 1;
    const side: Side | null = r.attackers === null ? null : r.attackers === team ? "attack" : "defence";
    const kills = rounds.kills.filter((k) => k.round === i).sort((a, b) => a.time - b.time);
    const stats = r.stats[puuid];
    const mine = kills.filter((k) => k.killer === puuid && k.victim !== puuid);
    const killed = mine.filter((k) => teamOf.get(k.victim) !== team).length;
    for (const k of mine) out.kills.push({ round, at: k.at, side, by: teamOf.get(k.victim) === team ? "teammate" : "enemy" });
    if (stats && !stats.away) out.rounds.push({ round, side, won: r.winner === team, hits: stats.hits, dealt: stats.dealt, weapon: stats.weapon, hitWho: stats.hitWho, kills: killed });

    if (r.plant?.by === puuid) out.plants.push({ round, at: r.plant.at, site: r.plant.site });

    // Who is dead, kill by kill. A kill lists where the living stand, so someone listed again after
    // their death was revived (Sage, Clove, Phoenix).
    const dead = new Set<string>();
    let alone: number | null = null; // against how many, while they're the last one alive
    kills.forEach((k, order) => {
      for (const id of Object.keys(k.where)) dead.delete(id);
      if (k.victim === puuid) died(k, order);
      dead.add(k.victim);
      if (mates.length === 0 || !mates.every((id) => dead.has(id))) alone = null;
      else if (!dead.has(puuid)) alone = Math.max(alone ?? 0, enemies.filter((id) => !dead.has(id)).length);
      // Dying after that keeps it: the round can still be won by the spike.
    });
    if (alone && r.winner === team) out.clutches.push({ round, against: alone });

    function died(k: RoundLog["kills"][number], order: number) {
      const near = mates.filter((id) => !dead.has(id)).flatMap((id) => (k.where[id] ? [distance(k.where[id], k.at)] : []));
      const nearest = near.length ? Math.round(Math.min(...near)) : null;
      const byEnemy = teamOf.get(k.killer) !== undefined && teamOf.get(k.killer) !== team;
      const traded = byEnemy && kills.some((x) => x.victim === k.killer && teamOf.get(x.killer) === team && x.time >= k.time && x.time - k.time <= TRADE_WINDOW_MS);
      const last = mates.length > 0 && mates.every((id) => dead.has(id));
      const candidate = byEnemy && killed === 0 && !traded && !last && !stats?.away;
      const silly = candidate ? sillyReasons({ first: order === 0, dealt: stats?.dealt ?? 0, nearest, earlier: out.deaths, at: k.at, round }, role) : null;
      out.deaths.push({ round, at: k.at, side, traded, nearest, ...(silly ? { silly } : {}) });
    }
  });
  return out;
}

/** What's kept of a match: these players' events and nobody else's. Null without round data. */
export function matchEvents(recap: MatchRecap, puuids: string[], nameOf: { agent(id: string): string; role(id: string): string | null; map: string }): MatchEvents | null {
  if (!recap.roundLog) return null;
  const teamOf = new Map(recap.players.map((p) => [p.puuid, p.teamId]));
  const players: MatchEvents["players"] = {};
  for (const p of recap.players) if (puuids.includes(p.puuid)) players[p.puuid] = eventsOf(recap.roundLog, teamOf, p.puuid, nameOf.agent(p.agentId), nameOf.role(p.agentId));
  return Object.keys(players).length ? { v: 1, matchId: recap.matchId, at: recap.startedAt, queue: recap.queue, map: nameOf.map, mapId: recap.mapId, players } : null;
}

/** Fewer deaths than this on a map say nothing about habits: they're shown, and nothing is circled. */
export const ENOUGH_DEATHS = 10;

/** The spot someone dies in most: its middle and how many deaths are within SAME_SPOT of it. Null when no spot has three, or there are too few deaths. */
export function repeatedSpot(deaths: { at: Point }[]): { at: Point; count: number } | null {
  if (deaths.length < ENOUGH_DEATHS) return null;
  let best: { at: Point }[] = [];
  for (const d of deaths) {
    const near = deaths.filter((o) => distance(o.at, d.at) <= SAME_SPOT);
    if (near.length > best.length) best = near;
  }
  if (best.length < 3) return null;
  const mean = (i: 0 | 1) => best.reduce((a, d) => a + d.at[i], 0) / best.length;
  return { at: [mean(0), mean(1)], count: best.length };
}

/** The named place closest to a spot, if one is close enough to say "near" it. The data has a point per place, not its outline. */
export function placeNear(places: { name: string; at: Point }[] | undefined, at: Point): string | null {
  const [best] = (places ?? []).map((p) => ({ name: p.name, far: distance(p.at, at) })).sort((a, b) => a.far - b.far);
  return best && best.far <= ALONE ? best.name : null;
}

const SHOTGUNS = ["Bucky", "Judge", "Shorty"];

export interface Bullets {
  /** Rounds without a shotgun, and the hits landed in them. */
  rounds: number;
  head: number;
  body: number;
  legs: number;
  /** Each pellet counts as a hit (Judge: 20 damage a hit, Vandal 64, on 88 matches), so these are kept apart. */
  shotgunRounds: number;
  shotgunHits: number;
  /** Rounds with hits on someone and no kill. */
  noKill: number;
}

/** Bullets landed. There's no telling how many were fired. */
export function bullets(p: Pick<PlayerEvents, "rounds">): Bullets {
  const out: Bullets = { rounds: 0, head: 0, body: 0, legs: 0, shotgunRounds: 0, shotgunHits: 0, noKill: 0 };
  for (const r of p.rounds) {
    const all = r.hits[0] + r.hits[1] + r.hits[2];
    if (all > 0 && r.kills === 0) out.noKill++;
    if (SHOTGUNS.includes(r.weapon ?? "")) {
      out.shotgunRounds++;
      out.shotgunHits += all;
      continue;
    }
    out.rounds++;
    out.head += r.hits[0];
    out.body += r.hits[1];
    out.legs += r.hits[2];
  }
  return out;
}

export interface EventStore {
  save(events: MatchEvents): Promise<void>;
  /** Match ID -> the players kept from it. */
  kept(): Promise<Map<string, Set<string>>>;
  /** One match, with everyone kept from it. */
  get(matchId: string): Promise<MatchEvents | null>;
  /** One player's matches, newest first. */
  of(puuid: string): Promise<(Omit<MatchEvents, "players"> & { mine: PlayerEvents })[]>;
}

const MATCH_ID = /^[0-9a-f-]{8,40}$/i;

/** One small file per match in `dir`. A match seen again keeps the players it had. */
export function createEventStore(dir: string): EventStore {
  let cache: Promise<Map<string, MatchEvents>> | null = null;
  let last: Promise<unknown> = Promise.resolve();

  /** Read once and shared, so nobody gets a copy that misses a save. */
  const load = () =>
    (cache ??= read().catch((err: unknown) => {
      cache = null;
      throw err;
    }));

  async function read(): Promise<Map<string, MatchEvents>> {
    const files = await readdir(dir).catch((err: unknown) => {
      if (errorCode(err) === "ENOENT") return [];
      throw err;
    });
    const all = new Map<string, MatchEvents>();
    for (const file of files.filter((f) => f.endsWith(".json"))) {
      try {
        const e = JSON.parse(await readFile(join(dir, file), "utf8")) as MatchEvents;
        if (e.v === 1 && e.matchId && e.players) all.set(e.matchId, e);
      } catch (err) {
        log.warn("a match's round events can't be read; skipping it", { file, error: err });
      }
    }
    return all;
  }

  async function save(events: MatchEvents) {
    if (!MATCH_ID.test(events.matchId)) throw new Error("not a match ID"); // it becomes a file name
    const all = await load();
    const merged = { ...events, players: { ...all.get(events.matchId)?.players, ...events.players } };
    await mkdir(dir, { recursive: true });
    await writeFileAtomic(join(dir, `${events.matchId}.json`), JSON.stringify(merged));
    all.set(events.matchId, merged);
  }

  return {
    save(events) {
      const next = last.then(() => save(events));
      last = next.catch(() => {});
      return next;
    },
    get: async (matchId) => (await load()).get(matchId) ?? null,
    kept: async () => new Map([...(await load())].map(([id, m]) => [id, new Set(Object.keys(m.players))])),
    of: async (puuid) =>
      [...(await load()).values()]
        .flatMap(({ players, ...match }) => (players[puuid] ? [{ ...match, mine: players[puuid] }] : []))
        .sort((a, b) => b.at.localeCompare(a.at)),
  };
}
