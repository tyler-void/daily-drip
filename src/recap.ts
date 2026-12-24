// Match recap, pure part (Match Recap Spec: Riot pd endpoints & stat formulas; HenrikDev integration).
//
// E11 (Riot match details) or H2 (a HenrikDev v4 match) -> MatchRecap: every player's K/D/A, ACS,
// HS% and ADR, and each team's result, with the same formulas for both. Field names confirmed by
// spikes S2 and S3 on 2026-11-25; both sources gave identical numbers for the same match.
// Names (map, agent, rank) are resolved later from valorant-api.com, except that HenrikDev already
// names the map. Nothing here does I/O.

import type { Point, RoundLog } from "./events.ts";

export interface RecapPlayer {
  puuid: string;
  /** "gameName#tagLine" as of this match; players rename, so it is re-read every match. */
  riotName: string | null;
  teamId: string;
  partyId: string | null;
  agentId: string;
  /** competitiveTier: 0 when unranked. */
  tier: number;
  kills: number | null;
  deaths: number | null;
  assists: number | null;
  /** Average combat score: score / rounds, rounded. Null when Riot sent no stats. */
  acs: number | null;
  /** The game's Performance Score (0 to 500, patch 13.06 on), rounded. Null when the source has none, never 0 for missing. */
  perf?: number | null;
  /**
   * What that score is built from, per round and unrounded (0.8 kills). Checked on 88 matches on
   * 2026-12-24: `deaths` is negative, nearer zero is better; `utility` follows casts per round, so it
   * depends on the agent more than on the player.
   */
  perfParts?: PerfParts | null;
  /** Headshot %: head / (head + body + leg) over every damage entry, rounded; null without shots. */
  hsPercent: number | null;
  /** Average damage per round, rounded. */
  adr: number | null;
  /** Body and leg shots as a share of hits, like hsPercent. */
  bodyPercent?: number | null;
  legPercent?: number | null;
  /** Average damage taken per round, rounded. */
  damageTaken?: number | null;
  /** Ability casts over the match, by slot (ability2 is the agent's signature, ultimate their ult). */
  abilities?: { grenade: number; ability1: number; ability2: number; ultimate: number } | null;
  /** Rounds the game marked them AFK. */
  afkRounds?: number;
  /** Money: average spent per round, and the gun they held most on pistol, eco and buy rounds (a name, or Riot's weapon UUID). */
  economy?: {
    avgSpent: number | null;
    /** What they carried (gun, armour, abilities): spent can be higher (guns bought for teammates). */
    avgLoadout?: number | null;
    pistol: string | null;
    eco: string | null;
    buy: string | null;
    /** How many different guns they held on buy rounds; `buy` is null when none was held twice. */
    buyGuns?: number;
  } | null;
  // From the round-by-round kills (both sources have them; absent when a source sent none):
  /** KAST %: rounds with a kill, assist, survival or trade (killer killed within 5 s), rounded. */
  kast?: number | null;
  /** Rounds where this player made the round's first kill / was its first death. */
  firstKills?: number;
  firstDeaths?: number;
  /** Rounds with exactly 4 kills, and aces (5 or more: the whole enemy team). */
  fourKs?: number;
  aces?: number;
  plants?: number;
  defuses?: number;
}

/** The modes whose scoreboard uses the Performance Score; elsewhere it isn't read. */
export const SCORED_QUEUES = ["competitive", "unrated", "swiftplay", "premier"];

export interface PerfParts {
  damage: number | null;
  kills: number | null;
  deaths: number | null;
  trades: number | null;
  assists: number | null;
  utility: number | null;
  plants: number | null;
  defuses: number | null;
}

/** One kill, the same shape from either source. */
export interface RoundKill {
  round: number;
  /** Milliseconds into the round. */
  time: number;
  killer: string;
  victim: string;
  assistants: string[];
}

export interface RoundEvents {
  kills: RoundKill[];
  /** PUUIDs of who planted and defused, by round. */
  planters: (string | null)[];
  defusers: (string | null)[];
  rounds: number;
}

/** A trade: the killer is killed by the victim's team within this long. */
export const TRADE_WINDOW_MS = 5000;

/** KAST, first kills and deaths, 4Ks, aces, plants and defuses, added to each player in place. */
export function addRoundStats(players: RecapPlayer[], ev: RoundEvents): void {
  if (ev.rounds === 0 || ev.kills.length === 0) return;
  const teamOf = new Map(players.map((p) => [p.puuid, p.teamId]));
  for (const p of players) {
    p.kast = 0;
    p.firstKills = p.firstDeaths = p.fourKs = p.aces = p.plants = p.defuses = 0;
  }
  const byId = new Map(players.map((p) => [p.puuid, p]));
  const kast = new Map(players.map((p) => [p.puuid, 0]));
  for (let r = 0; r < ev.rounds; r++) {
    const kills = ev.kills.filter((k) => k.round === r).sort((a, b) => a.time - b.time);
    const first = kills[0];
    if (first) {
      const fk = byId.get(first.killer);
      const fd = byId.get(first.victim);
      if (fk && fk.teamId !== fd?.teamId) fk.firstKills = (fk.firstKills ?? 0) + 1;
      if (fd) fd.firstDeaths = (fd.firstDeaths ?? 0) + 1;
    }
    // Multi-kills count different enemies: a revived player killed twice, or a teammate, doesn't add.
    const perKiller = new Map<string, Set<string>>();
    for (const k of kills) {
      if (teamOf.get(k.victim) === teamOf.get(k.killer)) continue;
      perKiller.set(k.killer, (perKiller.get(k.killer) ?? new Set()).add(k.victim));
    }
    for (const [killer, victims] of perKiller) {
      const p = byId.get(killer);
      if (!p) continue;
      if (victims.size >= 5) p.aces = (p.aces ?? 0) + 1;
      else if (victims.size === 4) p.fourKs = (p.fourKs ?? 0) + 1;
    }
    for (const p of players) {
      const id = p.puuid;
      const death = kills.find((k) => k.victim === id);
      const traded =
        death !== undefined &&
        teamOf.get(death.killer) !== p.teamId && // a fall or their own spike isn't avenged by itself
        kills.some((k) => k.victim === death.killer && k.time >= death.time && k.time - death.time <= TRADE_WINDOW_MS && teamOf.get(k.killer) === p.teamId);
      if (kills.some((k) => k.killer === id && teamOf.get(k.victim) !== p.teamId) || kills.some((k) => k.assistants.includes(id)) || !death || traded) kast.set(id, (kast.get(id) ?? 0) + 1);
    }
    const planter = byId.get(ev.planters[r] ?? "");
    const defuser = byId.get(ev.defusers[r] ?? "");
    if (planter) planter.plants = (planter.plants ?? 0) + 1;
    if (defuser) defuser.defuses = (defuser.defuses ?? 0) + 1;
  }
  for (const p of players) p.kast = Math.round((100 * (kast.get(p.puuid) ?? 0)) / ev.rounds);
}

export interface RecapTeam {
  teamId: string;
  won: boolean;
  roundsWon: number;
}

export interface MatchRecap {
  matchId: string;
  /** Riot's map path, e.g. "/Game/Maps/Ascent/Ascent" (E11), or valorant-api.com's map UUID (H2). */
  mapId: string;
  /** The map's name when the source gives it (H2); otherwise resolved from mapId. */
  mapName?: string;
  queue: string;
  startedAt: string;
  lengthMinutes: number;
  /** False while Riot is still processing: retried on the next poll, never posted (spec). */
  completed: boolean;
  rounds: number;
  teams: RecapTeam[];
  players: RecapPlayer[];
  /** Round by round, with places and hits (src/events.ts); only HenrikDev matches have it. */
  roundLog?: RoundLog;
}

export type TeamResult =
  | { kind: "victory" | "defeat" | "draw"; teamId: string; score: string }
  /** Tracked players on both teams. */
  | { kind: "split"; score: string };

/** One round of one player's money: what they spent, what they carried, and their main gun. */
export interface RoundBuy {
  round: number;
  loadout: number;
  weapon: string | null;
  spent?: number;
}

/** Below this loadout value (not a pistol round), a round is an eco. */
export const ECO_LOADOUT = 2500;

/** The pistol rounds: the first of each half (competitive halves are 12 rounds, swiftplay 4). */
export function pistolRounds(queue: string): number[] {
  if (queue === "swiftplay") return [0, 4];
  if (["competitive", "unrated", "premier", "newmap", ""].includes(queue)) return [0, 12];
  return [0];
}

/** Average spend and the most-held gun per kind of round; null where there's nothing to say. */
export function economyOf(buys: RoundBuy[], queue: string, avgSpent: number | null = null): RecapPlayer["economy"] {
  if (buys.length === 0 && avgSpent === null) return null;
  const pistols = pistolRounds(queue);
  const counts = (rounds: RoundBuy[]) => {
    const c = new Map<string, number>();
    for (const r of rounds) if (r.weapon) c.set(r.weapon, (c.get(r.weapon) ?? 0) + 1);
    return [...c.entries()].sort((a, b) => b[1] - a[1]);
  };
  // The most-held gun; with more than one gun and none held more often than the rest, there's no favourite.
  const favourite = (rounds: RoundBuy[]) => {
    const c = counts(rounds);
    const [first, second] = c;
    return first && !(second && second[1] === first[1]) ? first[0] : null;
  };
  const spentRounds = buys.filter((b) => typeof b.spent === "number");
  const buyRounds = buys.filter((b) => !pistols.includes(b.round) && b.loadout >= ECO_LOADOUT);
  return {
    avgSpent: avgSpent ?? (spentRounds.length ? Math.round(spentRounds.reduce((a, b) => a + (b.spent ?? 0), 0) / spentRounds.length) : null),
    avgLoadout: buys.length ? Math.round(buys.reduce((a, b) => a + b.loadout, 0) / buys.length) : null,
    pistol: favourite(buys.filter((b) => pistols.includes(b.round))),
    eco: favourite(buys.filter((b) => !pistols.includes(b.round) && b.loadout < ECO_LOADOUT)),
    buy: favourite(buyRounds),
    buyGuns: counts(buyRounds).length,
  };
}

const percent = (part: number, whole: number) => (whole > 0 ? Math.round((100 * part) / whole) : null);

/** E11 -> MatchRecap. Returns null if the body isn't a match (no matchInfo or players). */
export function recapFromMatchDetails(body: unknown): MatchRecap | null {
  const info = obj(field(body, "matchInfo"));
  const rawPlayers = arr(field(body, "players"));
  const matchId = str(info?.matchId);
  if (!info || !matchId || rawPlayers.length === 0) return null;

  const roundResults = arr(field(body, "roundResults"));
  // Per player: shots and damage over every round's damage entries.
  const shots = new Map<string, { head: number; body: number; leg: number; damage: number }>();
  const taken = new Map<string, number>();
  const buys = new Map<string, RoundBuy[]>();
  roundResults.forEach((round, r) => {
    for (const ps of arr(field(round, "playerStats"))) {
      const subject = str(field(ps, "subject"));
      if (!subject) continue;
      const total = shots.get(subject) ?? { head: 0, body: 0, leg: 0, damage: 0 };
      for (const d of arr(field(ps, "damage"))) {
        total.head += num(field(d, "headshots"));
        total.body += num(field(d, "bodyshots"));
        total.leg += num(field(d, "legshots"));
        total.damage += num(field(d, "damage"));
        const receiver = str(field(d, "receiver"));
        if (receiver) taken.set(receiver, (taken.get(receiver) ?? 0) + num(field(d, "damage")));
      }
      shots.set(subject, total);
      const econ = obj(field(ps, "economy"));
      if (econ) {
        const weapon = str(econ.weapon);
        buys.set(subject, [...(buys.get(subject) ?? []), { round: r, loadout: num(econ.loadoutValue), weapon: weapon ? weapon.toLowerCase() : null, spent: num(econ.spent) }]);
      }
    }
  });
  const queueId = str(info.queueID) ?? str(info.queueId) ?? "";

  const players: RecapPlayer[] = [];
  for (const p of rawPlayers) {
    const puuid = str(field(p, "subject"));
    if (!puuid) continue;
    const stats = obj(field(p, "stats"));
    // roundsPlayed per player; the match's round count when Riot sent no stats.
    const rounds = (stats ? num(stats.roundsPlayed) : 0) || roundResults.length || 1;
    const s = shots.get(puuid);
    const hits = s ? s.head + s.body + s.leg : 0;
    const name = str(field(p, "gameName"));
    const tag = str(field(p, "tagLine"));
    players.push({
      puuid,
      riotName: name ? (tag ? `${name}#${tag}` : name) : null,
      teamId: str(field(p, "teamId")) ?? "",
      partyId: str(field(p, "partyId")),
      agentId: (str(field(p, "characterId")) ?? "").toLowerCase(),
      tier: num(field(p, "competitiveTier")),
      kills: stats ? num(stats.kills) : null,
      deaths: stats ? num(stats.deaths) : null,
      assists: stats ? num(stats.assists) : null,
      acs: stats ? Math.round(num(stats.score) / rounds) : null,
      perf: null, // not in Riot's match details as far as is known; src/performance.ts adds it
      perfParts: null,
      hsPercent: s && hits > 0 ? Math.round((100 * s.head) / hits) : null,
      adr: s ? Math.round(s.damage / rounds) : null,
      bodyPercent: s ? percent(s.body, hits) : null,
      legPercent: s ? percent(s.leg, hits) : null,
      damageTaken: roundResults.length ? Math.round((taken.get(puuid) ?? 0) / rounds) : null,
      abilities: abilityCasts(obj(stats?.abilityCasts), "grenadeCasts", "ability1Casts", "ability2Casts", "ultimateCasts"),
      afkRounds: num(field(field(p, "behaviorFactors"), "afkRounds")),
      economy: economyOf(buys.get(puuid) ?? [], queueId),
    });
  }

  const teams = arr(field(body, "teams")).flatMap((t): RecapTeam[] => {
    const teamId = str(field(t, "teamId"));
    return teamId ? [{ teamId, won: field(t, "won") === true, roundsWon: num(field(t, "roundsWon")) }] : [];
  });

  // Kills are listed under each killer's playerStats, per round.
  addRoundStats(players, {
    rounds: roundResults.length,
    kills: roundResults.flatMap((round, r) =>
      arr(field(round, "playerStats")).flatMap((ps) =>
        arr(field(ps, "kills")).flatMap((k): RoundKill[] => {
          const killer = str(field(k, "killer")) ?? str(field(ps, "subject"));
          const victim = str(field(k, "victim"));
          return killer && victim ? [{ round: r, time: num(field(k, "roundTime")), killer, victim, assistants: arr(field(k, "assistants")).flatMap((a) => str(a) ?? []) }] : [];
        }),
      ),
    ),
    planters: roundResults.map((round) => str(field(round, "bombPlanter"))),
    defusers: roundResults.map((round) => str(field(round, "bombDefuser"))),
  });

  return {
    matchId,
    mapId: str(info.mapId) ?? "",
    // S2: the key is "queueID"; accept "queueId" too in case Riot normalises it.
    queue: queueId,
    startedAt: new Date(num(info.gameStartMillis)).toISOString(),
    lengthMinutes: Math.round(num(info.gameLengthMillis) / 60_000),
    completed: info.isCompleted === true,
    rounds: roundResults.length,
    teams,
    players,
  };
}

/**
 * H2 (one entry of HenrikDev's v4 matches `data`) -> MatchRecap. Its per-player totals replace
 * E11's per-round damage entries: ACS = score / rounds, HS% = head / (head + body + leg), ADR =
 * damage dealt / rounds, with rounds = the length of the match's `rounds` array (spec).
 */
export function recapFromHenrikMatch(match: unknown): MatchRecap | null {
  const meta = obj(field(match, "metadata"));
  const matchId = str(meta?.match_id);
  const rawPlayers = arr(field(match, "players"));
  if (!meta || !matchId || rawPlayers.length === 0) return null;
  const rounds = arr(field(match, "rounds")).length;
  // Per round, each player's loadout and main gun (HenrikDev names the gun).
  const henrikBuys = new Map<string, RoundBuy[]>();
  arr(field(match, "rounds")).forEach((round, r) => {
    for (const st of arr(field(round, "stats"))) {
      const puuid = str(field(field(st, "player"), "puuid"));
      const econ = obj(field(st, "economy"));
      if (!puuid || !econ) continue;
      henrikBuys.set(puuid, [...(henrikBuys.get(puuid) ?? []), { round: r, loadout: num(econ.loadout_value), weapon: str(field(econ.weapon, "name")) }]);
    }
  });
  const players = rawPlayers.flatMap((p): RecapPlayer[] => {
    const puuid = str(field(p, "puuid"));
    if (!puuid) return [];
    const stats = obj(field(p, "stats"));
    const perRound = rounds || 1;
    const head = num(stats?.headshots);
    const hits = head + num(stats?.bodyshots) + num(stats?.legshots);
    const damage = obj(stats?.damage);
    const name = str(field(p, "name"));
    const tag = str(field(p, "tag"));
    return [
      {
        puuid,
        riotName: name ? (tag ? `${name}#${tag}` : name) : null,
        teamId: str(field(p, "team_id")) ?? "",
        partyId: str(field(p, "party_id")),
        agentId: (str(field(field(p, "agent"), "id")) ?? "").toLowerCase(),
        tier: num(field(field(p, "tier"), "id")),
        kills: stats ? num(stats.kills) : null,
        deaths: stats ? num(stats.deaths) : null,
        assists: stats ? num(stats.assists) : null,
        acs: stats ? Math.round(num(stats.score) / perRound) : null,
        ...performanceOf(SCORED_QUEUES.includes(str(obj(meta.queue)?.id) ?? "") ? obj(field(p, "performance")) : null),
        hsPercent: hits > 0 ? Math.round((100 * head) / hits) : null,
        adr: stats ? Math.round(num(damage ? damage.dealt : stats.damage) / perRound) : null,
        bodyPercent: percent(num(stats?.bodyshots), hits),
        legPercent: percent(num(stats?.legshots), hits),
        damageTaken: damage && typeof damage.received === "number" ? Math.round(damage.received / perRound) : null,
        abilities: abilityCasts(obj(field(p, "ability_casts")), "grenade", "ability1", "ability2", "ultimate"),
        afkRounds: num(field(field(p, "behavior"), "afk_rounds")),
        economy: economyOf(
          henrikBuys.get(puuid) ?? [],
          str(obj(meta.queue)?.id) ?? "",
          typeof field(field(field(p, "economy"), "spent"), "average") === "number" ? Math.round(num(field(field(field(p, "economy"), "spent"), "average"))) : null,
        ),
      },
    ];
  });
  const teams = arr(field(match, "teams")).flatMap((t): RecapTeam[] => {
    const teamId = str(field(t, "team_id"));
    return teamId ? [{ teamId, won: field(t, "won") === true, roundsWon: num(field(field(t, "rounds"), "won")) }] : [];
  });
  const roundList = arr(field(match, "rounds"));
  addRoundStats(players, {
    rounds,
    kills: arr(field(match, "kills")).flatMap((k): RoundKill[] => {
      const killer = str(field(field(k, "killer"), "puuid"));
      const victim = str(field(field(k, "victim"), "puuid"));
      return killer && victim
        ? [{ round: num(field(k, "round")), time: num(field(k, "time_in_round_in_ms")), killer, victim, assistants: arr(field(k, "assistants")).flatMap((a) => str(field(a, "puuid")) ?? []) }]
        : [];
    }),
    planters: roundList.map((r) => str(field(field(field(r, "plant"), "player"), "puuid"))),
    defusers: roundList.map((r) => str(field(field(field(r, "defuse"), "player"), "puuid"))),
  });
  const map = obj(meta.map);
  return {
    matchId,
    mapId: str(map?.id) ?? "",
    mapName: str(map?.name) ?? undefined,
    queue: str(obj(meta.queue)?.id) ?? "",
    startedAt: str(meta.started_at) ?? new Date(0).toISOString(),
    lengthMinutes: Math.round(num(meta.game_length_in_ms) / 60_000),
    completed: meta.is_completed === true,
    rounds,
    teams,
    players,
    ...(roundList.length && teams.length === 2 ? { roundLog: roundLogOf(match, teams.map((t) => t.teamId), new Map(players.map((p) => [p.puuid, p.teamId]))) } : {}),
  };
}

/**
 * The result for the tracked players' team: "13–9" is their rounds first. Tracked players on both
 * teams make it a "split" (spec: Recap message). Neither team winning is a draw.
 */
export function teamResult(recap: MatchRecap, trackedPuuids: string[]): TeamResult | null {
  const tracked = recap.players.filter((p) => trackedPuuids.includes(p.puuid));
  const teamIds = [...new Set(tracked.map((p) => p.teamId))];
  if (teamIds.length === 0) return null;
  if (teamIds.length > 1) {
    const [a, b] = recap.teams;
    return { kind: "split", score: a && b ? `${a.roundsWon}–${b.roundsWon}` : "" };
  }
  const teamId = teamIds[0] as string;
  const mine = recap.teams.find((t) => t.teamId === teamId);
  const theirs = recap.teams.find((t) => t.teamId !== teamId);
  const score = `${mine?.roundsWon ?? 0}–${theirs?.roundsWon ?? 0}`;
  const kind = mine?.won ? "victory" : theirs?.won ? "defeat" : "draw";
  return { kind, teamId, score };
}

/** Players of one team, highest ACS first (players without stats last). */
export function teamByAcs(recap: MatchRecap, teamId: string): RecapPlayer[] {
  return recap.players.filter((p) => p.teamId === teamId).sort((a, b) => (b.acs ?? -1) - (a.acs ?? -1));
}

/** Ability casts by slot, from either source's field names; null when the source has none. */
function abilityCasts(o: Record<string, unknown> | null, grenade: string, ability1: string, ability2: string, ultimate: string): RecapPlayer["abilities"] {
  if (!o) return null;
  return { grenade: num(o[grenade]), ability1: num(o[ability1]), ability2: num(o[ability2]), ultimate: num(o[ultimate]) };
}

/** H2's rounds and kills, for src/events.ts. The winning side's role says who attacked. */
function roundLogOf(match: unknown, teamIds: string[], teamOf: Map<string, string>): RoundLog {
  const at = (l: unknown): Point | null => (typeof field(l, "x") === "number" && typeof field(l, "y") === "number" ? [num(field(l, "x")), num(field(l, "y"))] : null);
  return {
    rounds: arr(field(match, "rounds")).map((r) => {
      const winner = str(field(r, "winning_team"));
      const role = str(field(r, "winning_team_role"))?.toLowerCase();
      const other = teamIds.find((t) => t !== winner) ?? null;
      const stats: RoundLog["rounds"][number]["stats"] = {};
      for (const s of arr(field(r, "stats"))) {
        const puuid = str(field(field(s, "player"), "puuid"));
        if (!puuid) continue;
        // Enemies only: 2% of the entries are damage to oneself or a teammate.
        const events = arr(field(s, "damage_events")).filter((e) => teamOf.get(str(field(field(e, "player"), "puuid")) ?? "") !== teamOf.get(puuid));
        const sum = (key: string) => events.reduce((a: number, e) => a + num(field(e, key)), 0);
        stats[puuid] = {
          dealt: sum("damage"),
          hits: [sum("headshots"), sum("bodyshots"), sum("legshots")],
          hitWho: new Set(events.flatMap((e) => str(field(field(e, "player"), "puuid")) ?? [])).size,
          weapon: str(field(field(field(s, "economy"), "weapon"), "name")),
          away: field(s, "was_afk") === true || field(s, "stayed_in_spawn") === true,
        };
      }
      const plant = field(r, "plant");
      const planter = str(field(field(plant, "player"), "puuid"));
      return { winner, plant: planter ? { by: planter, time: num(field(plant, "round_time_in_ms")), at: at(field(plant, "location")), site: str(field(plant, "site")) } : null, attackers: role?.startsWith("att") ? winner : role?.startsWith("def") ? other : null, stats };
    }),
    kills: arr(field(match, "kills")).flatMap((k): RoundLog["kills"] => {
      const killer = str(field(field(k, "killer"), "puuid"));
      const victim = str(field(field(k, "victim"), "puuid"));
      const place = at(field(k, "location"));
      if (!killer || !victim || !place) return [];
      const where: Record<string, Point> = {};
      for (const l of arr(field(k, "player_locations"))) {
        const puuid = str(field(field(l, "player"), "puuid"));
        const p = at(field(l, "location"));
        if (puuid && p) where[puuid] = p;
      }
      return [{ round: num(field(k, "round")), time: num(field(k, "time_in_round_in_ms")), killer, victim, at: place, where }];
    }),
  };
}

/** H2's `performance`: the score and its parts, each null when absent. */
function performanceOf(o: Record<string, unknown> | null): Pick<RecapPlayer, "perf" | "perfParts"> {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  const score = n(o?.score);
  const b = obj(o?.breakdown);
  return {
    perf: score === null ? null : Math.round(score),
    perfParts: b
      ? { damage: n(b.damage), kills: n(b.adjusted_kills), deaths: n(b.adjusted_deaths), trades: n(b.trades), assists: n(b.assists), utility: n(b.utility_usage), plants: n(b.plants), defuses: n(b.defuses) }
      : null,
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function obj(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function arr(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function num(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
