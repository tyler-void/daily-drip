// Performance Score, the game's own scoreboard number since patch 13.06 (0 to 500), for matches read
// through a linked player's Riot session: Riot's match details don't show it as far as is known, so
// the same match is asked for once from HenrikDev and only the scores are taken from it.

import type { Henrik } from "./henrik.ts";
import { log } from "./log.ts";
import { type MatchRecap, SCORED_QUEUES } from "./recap.ts";

const WAIT_MS = 20_000;
/** A match HenrikDev had no scores for isn't asked for again on every click, only after a while. */
const MISS_MS = 10 * 60_000;
const misses = new Map<string, number>();

/** The recap with scores where HenrikDev has them; the same recap when it doesn't, is slow, or fails. */
export async function withPerformance(recap: MatchRecap, henrik: Pick<Henrik, "match"> | null, region: string, waitMs = WAIT_MS): Promise<MatchRecap> {
  if (!henrik || !recap.completed || !SCORED_QUEUES.includes(recap.queue) || recap.players.some((p) => p.perf != null)) return recap;
  if (Date.now() - (misses.get(recap.matchId) ?? 0) < MISS_MS) return recap;
  misses.set(recap.matchId, Date.now()); // until it's found: a second click meanwhile doesn't ask again either
  if (misses.size > 200) misses.delete(misses.keys().next().value as string);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    });
    const other = await Promise.race([henrik.match(region, recap.matchId), late]);
    if (!other?.players.some((p) => p.perf != null)) return recap;
    misses.delete(recap.matchId);
    const scored = new Map(other.players.map((p) => [p.puuid, p]));
    return { ...recap, players: recap.players.map((p) => ({ ...p, perf: scored.get(p.puuid)?.perf ?? null, perfParts: scored.get(p.puuid)?.perfParts ?? null })) };
  } catch (err) {
    log.info("no Performance Score for this match; ranking by ACS", { match: recap.matchId.slice(0, 8), error: err });
    return recap;
  } finally {
    clearTimeout(timer);
  }
}
