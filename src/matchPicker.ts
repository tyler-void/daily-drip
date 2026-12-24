// The `match` option's list for /recap show, /praise and /blame: the chosen player's recent
// matches, newest first, each labelled with what's known about it ("3 · Victory 13–9 · Ascent ·
// Competitive · Jett 21/14/5 · 3h ago"). The value is the match ID.
//
// Discord gives autocomplete 3 seconds, so everything is cached: the player (10 min), their match
// list (2 min), and each match's details (for good, in the shared match cache). What isn't ready in
// time shows as a shorter label, filled in in the background for the next keystroke. Details are
// read through any working session, so a player whose own sign-in died still gets full labels.

import type { CatalogNames } from "./catalog.ts";
import { log } from "./log.ts";
import { queueName } from "./notify/recapMessage.ts";
import { teamResult } from "./recap.ts";
import { type LookupDeps, MAX_MATCH_NUMBER, matchById, type Person, type RecentMatch, recentMatches, resolvePlayer, type Target } from "./recapLookup.ts";

export interface MatchPickerDeps {
  people(): Person[];
  lookup: LookupDeps;
  names(): CatalogNames | null;
  now?: () => number;
  /** How long autocomplete may wait for a fresh list. */
  budgetMs?: number;
}

export interface MatchPicker {
  /** Choices for the `match` option: `playerInput` is the `player` option as typed (empty = the caller). */
  choices(callerId: string, playerInput: string | null, typed: string): Promise<{ name: string; value: string }[]>;
}

const TARGET_TTL = 10 * 60_000;
const LIST_TTL = 2 * 60_000;

/** "3h ago", "2d ago". */
export function ago(iso: string, now: number): string {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
}

/** One choice's label, at most 100 characters (Discord's limit). */
export function matchLabel(i: number, m: RecentMatch, puuid: string, names: CatalogNames | null, now: number): string {
  const r = m.recap;
  const parts = [`${i + 1}`];
  if (r) {
    const result = teamResult(r, [puuid]);
    if (result && result.kind !== "split") parts.push(`${result.kind === "victory" ? "Victory" : result.kind === "defeat" ? "Defeat" : "Draw"} ${result.score}`);
    parts.push(r.mapName ?? names?.maps[r.mapId] ?? names?.maps[r.mapId.toLowerCase()] ?? "Unknown map");
  }
  parts.push(queueName(m.queue));
  const me = r?.players.find((p) => p.puuid === puuid);
  if (me) parts.push(`${names?.agents[me.agentId] ?? "Agent"} ${me.kills ?? "?"}/${me.deaths ?? "?"}/${me.assists ?? "?"}`);
  parts.push(ago(m.startedAt, now));
  return parts.join(" · ").slice(0, 100);
}

export function createMatchPicker(deps: MatchPickerDeps): MatchPicker {
  const now = deps.now ?? Date.now;
  const targets = new Map<string, { at: number; target: Promise<Target | null> }>();
  const lists = new Map<string, { at: number; list: Promise<RecentMatch[]> }>();
  const filling = new Map<string, Promise<void>>();

  function targetFor(callerId: string, input: string | null): Promise<Target | null> {
    const key = `${callerId}|${(input ?? "").trim().toLowerCase()}`;
    const hit = targets.get(key);
    if (hit && now() - hit.at < TARGET_TTL) return hit.target;
    const target = resolvePlayer(input, callerId, deps.people(), deps.lookup.henrik)
      .then((r) => (r.ok ? r.value : null))
      .catch(() => null);
    targets.set(key, { at: now(), target });
    return target;
  }

  function listFor(target: Target): Promise<RecentMatch[]> {
    const puuid = target.kind === "person" ? target.person.puuid : target.account.puuid;
    const hit = lists.get(puuid);
    if (hit && now() - hit.at < LIST_TTL) return hit.list;
    // Without their rounds, which are most of a match's size and no use in a list.
    const list = recentMatches(target, MAX_MATCH_NUMBER, deps.lookup).then((all) => all.map((m) => (m.recap?.roundLog ? { ...m, recap: { ...m.recap, roundLog: undefined } } : m))).catch((err: unknown) => {
      lists.delete(puuid);
      throw err;
    });
    lists.set(puuid, { at: now(), list });
    return list;
  }

  /**
   * Details for listed matches the cache doesn't have yet (linked people's lists come without), four at
   * a time, through any working session (src/recapLookup.ts matchById). One fill per player at once.
   */
  function fill(target: Target, list: RecentMatch[]): Promise<void> {
    const cache = deps.lookup.cache;
    if (!cache) return Promise.resolve();
    const puuid = target.kind === "person" ? target.person.puuid : target.account.puuid;
    const missing = list.filter((m) => !m.recap && !cache.get(m.matchId));
    if (missing.length === 0) return Promise.resolve();
    const running = filling.get(puuid);
    if (running) return running;
    const people = deps.people();
    const queue = [...missing];
    const worker = async () => {
      for (let m = queue.shift(); m; m = queue.shift()) await matchById(m.matchId, people, deps.lookup, puuid);
    };
    const done = Promise.all([worker(), worker(), worker(), worker()])
      .then(() => undefined)
      .catch((err: unknown) => log.debug("match picker: details not filled", { error: err }))
      .finally(() => filling.delete(puuid));
    filling.set(puuid, done);
    return done;
  }

  return {
    async choices(callerId, playerInput, typed) {
      // One deadline for the whole answer (Discord gives 3 s): finding the player, their list and the
      // details share it. Wall-clock time, not deps.now, which labels use and tests fix.
      const deadline = performance.now() + (deps.budgetMs ?? 2200);
      const left = () => Math.max(0, deadline - performance.now());
      const timeout = <T>(p: Promise<T>) => Promise.race([p, new Promise<"slow">((resolve) => setTimeout(() => resolve("slow"), left()))]);
      const target = await timeout(targetFor(callerId, playerInput));
      if (target === "slow") return [{ name: "Finding that player… type a letter to refresh", value: "1" }];
      if (!target) return [];
      let list: RecentMatch[] | "slow";
      try {
        list = await timeout(listFor(target));
      } catch {
        return [{ name: "Couldn't load their matches; type a number from 1 (latest) to 10", value: "1" }];
      }
      if (list === "slow") return [{ name: "Loading their recent matches… type a letter to refresh", value: "1" }];
      // Wait for the details within what's left; the rest fill in for the next keystroke.
      const remaining = left();
      if (remaining > 0) await Promise.race([fill(target, list), new Promise((resolve) => setTimeout(resolve, remaining))]);
      else void fill(target, list);
      const puuid = target.kind === "person" ? target.person.puuid : target.account.puuid;
      const names = deps.names();
      const q = typed.trim().toLowerCase();
      return list
        .map((m, i) => ({ name: matchLabel(i, { ...m, recap: m.recap ?? deps.lookup.cache?.get(m.matchId) }, puuid, names, now()), value: m.matchId }))
        // A number picks that match; anything else filters the labels (a map, an agent, "victory").
        .filter((c) => !q || (/^\d+$/.test(q) ? c.name.startsWith(`${q} ·`) : c.name.toLowerCase().includes(q)))
        .slice(0, 25);
    },
  };
}
