// Performance Score, the game's own scoreboard number since patch 13.06 (0 to 500), for matches read
// through a linked player's Riot session: Riot's match details don't show it as far as is known, so
// the same match is asked for once from HenrikDev and only the scores are taken from it.

import type { Henrik } from "./henrik.ts";
import { log } from "./log.ts";
import type { MatchRecap } from "./recap.ts";

/** The modes whose scoreboard uses it. */
export const SCORED_QUEUES = ["competitive", "unrated", "swiftplay", "premier"];
const WAIT_MS = 20_000;

/** The recap with scores where HenrikDev has them; the same recap when it doesn't, is slow, or fails. */
export async function withPerformance(recap: MatchRecap, henrik: Pick<Henrik, "match"> | null, region: string, waitMs = WAIT_MS): Promise<MatchRecap> {
  if (!henrik || !recap.completed || !SCORED_QUEUES.includes(recap.queue) || recap.players.some((p) => p.perf != null)) return recap;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), waitMs);
    });
    const other = await Promise.race([henrik.match(region, recap.matchId), late]);
    if (!other) return recap;
    const scored = new Map(other.players.map((p) => [p.puuid, p]));
    return { ...recap, players: recap.players.map((p) => ({ ...p, perf: scored.get(p.puuid)?.perf ?? null, perfParts: scored.get(p.puuid)?.perfParts ?? null })) };
  } catch (err) {
    log.info("no Performance Score for this match; ranking by ACS", { match: recap.matchId.slice(0, 8), error: err });
    return recap;
  } finally {
    clearTimeout(timer);
  }
}
