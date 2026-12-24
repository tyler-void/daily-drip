// /recap show: a recap of anyone's recent match, on demand, as well as the automatic one after each
// match. Pure apart from the injected fetchers.
//
// Who: empty means the person asking. Otherwise a stored person (autocomplete values "user:<id>"),
// a Riot ID "Name#TAG" (a stored person with that Riot ID, else any account through HenrikDev),
// or a Discord username of someone the bot knows.
// Which: 1 is the latest match, 2 the one before, up to 10.
// From where: linked people (the owner, and members who /link'ed) through their own Riot session,
// with exact RR; everyone else through HenrikDev. A linked person whose Riot sign-in has died is read
// through HenrikDev too, rather than failing.

import type { HenrikAccount, Henrik } from "./henrik.ts";
import { log } from "./log.ts";
import { LoginDeadError } from "./riot/login.ts";
import type { MatchRecap } from "./recap.ts";
import type { RrState } from "./notify/recapMessage.ts";
import type { PdApi } from "./recapPoll.ts";
import type { Session } from "./riot/auth.ts";
import type { RosterEntry } from "./roster.ts";

export const MAX_MATCH_NUMBER = 10;

/** Someone the bot knows: linked (owner or member, with a session) or followed (HenrikDev only). */
export interface Person {
  discordUserId: string;
  discordUsername: string | null;
  riotName: string | null;
  puuid: string;
  /** Linked people have their own Riot session; followed ones are read through HenrikDev. */
  linked: boolean;
  /** HenrikDev region, for followed people. */
  region: string | null;
}

export type Target =
  | { kind: "person"; person: Person }
  /** A Riot ID the bot doesn't know: HenrikDev only. */
  | { kind: "riot"; account: HenrikAccount };

export type Result<T> = { ok: true; value: T } | { ok: false; reason: string };

/** Autocomplete for "player": people the bot knows, matching what's typed; and a typed Riot ID to look up. */
export function playerChoices(people: Person[], typed: string, limit = 25): { name: string; value: string }[] {
  const q = typed.trim().toLowerCase();
  const label = (p: Person) => [p.discordUsername, p.riotName ? `(${p.riotName})` : null].filter(Boolean).join(" ") || p.puuid.slice(0, 8);
  const matches = people
    .filter((p) => !q || [p.discordUsername, p.riotName].some((n) => n?.toLowerCase().includes(q)))
    .sort((a, b) => label(a).localeCompare(label(b)))
    .map((p) => ({ name: label(p).slice(0, 100), value: `user:${p.discordUserId}` }));
  const out = typed.includes("#") && !people.some((p) => p.riotName?.toLowerCase() === q) ? [{ name: `Look up ${typed.trim()}`.slice(0, 100), value: `riot:${typed.trim()}`.slice(0, 100) }] : [];
  return [...out, ...matches].slice(0, limit);
}

export async function resolvePlayer(input: string | null, callerId: string, people: Person[], henrik: Henrik | null): Promise<Result<Target>> {
  const text = (input ?? "").trim();
  const byId = (id: string) => people.find((p) => p.discordUserId === id);

  if (!text) {
    const me = byId(callerId);
    return me ? { ok: true, value: { kind: "person", person: me } } : { ok: false, reason: "You aren't linked or followed on the bot; pick a player, or type a Riot ID like Name#TAG." };
  }
  if (text.startsWith("user:")) {
    const p = byId(text.slice(5));
    return p ? { ok: true, value: { kind: "person", person: p } } : { ok: false, reason: "That person isn't on the bot any more." };
  }
  const riotId = text.startsWith("riot:") ? text.slice(5) : text.includes("#") ? text : null;
  if (riotId) {
    const known = people.find((p) => p.riotName?.toLowerCase() === riotId.toLowerCase());
    if (known) return { ok: true, value: { kind: "person", person: known } };
    if (!henrik) return { ok: false, reason: "Looking up Riot IDs isn't set up on this bot (no HenrikDev key)." };
    const account = await henrik.account(riotId);
    return account ? { ok: true, value: { kind: "riot", account } } : { ok: false, reason: `No Riot account is called **${riotId}**.` };
  }
  // A Discord username of someone the bot knows: exact first, then a part only one name contains.
  const q = text.replace(/^@/, "").toLowerCase();
  const exact = people.find((p) => p.discordUsername?.toLowerCase() === q);
  const partial = people.filter((p) => p.discordUsername?.toLowerCase().includes(q));
  const person = exact ?? (partial.length === 1 ? partial[0] : undefined);
  if (person) return { ok: true, value: { kind: "person", person } };
  return { ok: false, reason: partial.length > 1 ? `**${text}** matches ${partial.length} people; pick one of the suggestions.` : `Nobody on the bot is called **${text}**. Type a Riot ID like Name#TAG to look anyone up.` };
}

/** Match details by ID, kept across lookups: a match never changes once it's over. */
export interface MatchCache {
  get(matchId: string): MatchRecap | undefined;
  set(recap: MatchRecap): void;
}

export function createMatchCache(max = 300): MatchCache {
  const map = new Map<string, MatchRecap>();
  return {
    get: (id) => map.get(id),
    set(recap) {
      if (!recap.completed) return;
      map.delete(recap.matchId);
      // Nobody asks a kept match for its rounds, and they're most of its size.
      map.set(recap.matchId, recap.roundLog ? { ...recap, roundLog: undefined } : recap);
      if (map.size > max) map.delete(map.keys().next().value as string);
    },
  };
}

export interface LookupDeps {
  pd: PdApi | null;
  henrik: Henrik | null;
  cache?: MatchCache;
  /** Adds the Performance Score to a match read through Riot, before it's judged (src/performance.ts). */
  topUp?: (recap: MatchRecap) => Promise<MatchRecap>;
}

/** Which match: the Nth most recent (1 = latest), or a match ID (from the match picker). */
export type MatchPick = { n: number } | { matchId: string };

const MATCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The `match` option: empty is the latest, a number counts back, a match ID picks that match. */
export function parseMatchPick(input: string | null): Result<MatchPick> {
  const text = (input ?? "").trim();
  if (!text) return { ok: true, value: { n: 1 } };
  if (MATCH_ID.test(text)) return { ok: true, value: { matchId: text.toLowerCase() } };
  const n = Number(text);
  if (Number.isInteger(n) && n >= 1 && n <= MAX_MATCH_NUMBER) return { ok: true, value: { n } };
  return { ok: false, reason: `Pick a match from the list, or type a number from 1 (latest) to ${MAX_MATCH_NUMBER}.` };
}

/** A recent match, as the history lists it; `recap` when its details are already known. */
export interface RecentMatch {
  matchId: string;
  startedAt: string;
  queue: string;
  recap?: MatchRecap;
}

const targetPuuid = (t: Target) => (t.kind === "person" ? t.person.puuid : t.account.puuid);
const targetRegion = (t: Target) => (t.kind === "person" ? (t.person.region ?? "ap") : t.account.region);
const targetName = (t: Target) => (t.kind === "person" ? (t.person.riotName ?? "They") : `${t.account.name}#${t.account.tag}`);

/** Run `fn` with a linked person's session; null when they aren't linked, or their sign-in has died and HenrikDev can stand in. */
async function viaPd<T>(target: Target, deps: LookupDeps, fn: (pd: PdApi, session: Session) => Promise<T>): Promise<T | null> {
  if (target.kind !== "person" || !target.person.linked || !deps.pd) return null;
  const pd = deps.pd;
  try {
    return await fn(pd, await pd.session(asEntry(target.person)));
  } catch (err) {
    if (!(err instanceof LoginDeadError) || !deps.henrik) throw err;
    log.warn("a linked person's Riot sign-in is dead; reading their matches through HenrikDev", { member: target.person.discordUsername ?? target.person.discordUserId });
    return null;
  }
}

/** The target's newest `count` matches, newest first, with details where the cache (or HenrikDev) has them. */
export async function recentMatches(target: Target, count: number, deps: LookupDeps): Promise<RecentMatch[]> {
  const fromPd = await viaPd(target, deps, (pd, session) => pd.history(session, count));
  if (fromPd) return fromPd.map((h) => ({ ...h, recap: deps.cache?.get(h.matchId) }));
  if (!deps.henrik) throw new Error("Looking up matches for people who aren't linked needs a HenrikDev key.");
  const recaps = await deps.henrik.matches(targetRegion(target), targetPuuid(target), count);
  for (const r of recaps) deps.cache?.set(r);
  return recaps.map((r) => ({ matchId: r.matchId, startedAt: r.startedAt, queue: r.queue, recap: r }));
}

/** One match's details: the cache, else the target's own session, else HenrikDev. */
async function details(target: Target, matchId: string, deps: LookupDeps): Promise<MatchRecap | null> {
  const cached = deps.cache?.get(matchId);
  if (cached) return cached;
  let recap = await viaPd(target, deps, (pd, session) => pd.details(session, matchId));
  if (!recap) {
    if (!deps.henrik) throw new Error("Looking up matches for people who aren't linked needs a HenrikDev key.");
    recap = await deps.henrik.match(targetRegion(target), matchId);
  }
  if (recap) deps.cache?.set(recap);
  return recap;
}

/**
 * Any match by ID, for the buttons under a recap and the match picker: the cache, else a linked
 * person's session (match details are readable with any session; `avoid`'s last, since theirs may be
 * the one that died), else HenrikDev. Null when nobody can read it.
 */
export async function matchById(matchId: string, people: Person[], deps: LookupDeps, avoid?: string): Promise<MatchRecap | null> {
  const cached = deps.cache?.get(matchId);
  if (cached) return cached;
  const linked = people.filter((p) => p.linked);
  const readers = [...linked.filter((p) => p.puuid !== avoid), ...linked.filter((p) => p.puuid === avoid)].slice(0, 3);
  for (const reader of readers) {
    const recap = await viaPd({ kind: "person", person: reader }, deps, (pd, session) => pd.details(session, matchId)).catch(() => null);
    if (recap) {
      deps.cache?.set(recap);
      return recap;
    }
  }
  if (!deps.henrik) return null;
  const recap = await deps.henrik.match("ap", matchId).catch(() => null);
  if (recap) deps.cache?.set(recap);
  return recap;
}

/** matchById for a match about to be judged or coached: with its Performance Score where there is one. */
export async function matchToJudge(matchId: string, people: Person[], deps: LookupDeps): Promise<MatchRecap | null> {
  const recap = await matchById(matchId, people, deps);
  return recap && scored(recap, deps);
}

async function scored(recap: MatchRecap, deps: LookupDeps): Promise<MatchRecap> {
  const full = deps.topUp ? await deps.topUp(recap) : recap;
  if (full !== recap) deps.cache?.set(full);
  return full;
}

/** The picked match, with the target's RR when it's a competitive match and known. */
export async function findMatch(target: Target, pick: MatchPick, deps: LookupDeps): Promise<Result<{ recap: MatchRecap; puuid: string; rr: Record<string, RrState> }>> {
  const puuid = targetPuuid(target);
  let matchId: string;
  let known: MatchRecap | undefined;
  if ("n" in pick) {
    if (!Number.isInteger(pick.n) || pick.n < 1 || pick.n > MAX_MATCH_NUMBER) return { ok: false, reason: `Pick a match number from 1 (latest) to ${MAX_MATCH_NUMBER}.` };
    const list = await recentMatches(target, pick.n, deps);
    const entry = list[pick.n - 1];
    if (!entry) return { ok: false, reason: `${targetName(target)} has no match number ${pick.n} in their recent history.` };
    matchId = entry.matchId;
    known = entry.recap;
  } else {
    matchId = pick.matchId;
  }
  const found = known ?? (await details(target, matchId, deps));
  if (!found) return { ok: false, reason: "Couldn't find that match." };
  if (!found.players.some((p) => p.puuid === puuid)) return { ok: false, reason: `${targetName(target)} didn't play in that match.` };
  const recap = await scored(found, deps);
  const rr: Record<string, RrState> = {};
  if (recap.queue === "competitive") {
    const fromPd = await viaPd(target, deps, (pd, session) => pd.rr(session));
    const updates = fromPd ?? (deps.henrik ? await deps.henrik.rrHistory(targetRegion(target), puuid) : []);
    rr[puuid] = updates.find((u) => u.matchId === recap.matchId) ?? "none";
  }
  return { ok: true, value: { recap, puuid, rr } };
}

/** The target's Nth most recent match (1 = latest). */
export function nthMatch(target: Target, n: number, deps: LookupDeps) {
  return findMatch(target, { n }, deps);
}

/** A linked person as the roster entry shape the session cache keys on. */
function asEntry(p: Person): RosterEntry {
  return { discordUserId: p.discordUserId, tier: "linked", enabled: true, trigger: "presence", puuid: p.puuid, riotName: p.riotName, region: null, addedAt: "" };
}
