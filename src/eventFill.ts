// Matches logged before round events were kept: read again from HenrikDev, one a minute at most, so
// the death map isn't empty on its first day. It only fills in what the log already knows about:
// the same matches and the same players, and only those who still have recaps on. Nothing is posted.

import type { EventStore, MatchEvents } from "./events.ts";
import { log } from "./log.ts";
import type { MatchRow } from "./matchLog.ts";
import type { MatchRecap } from "./recap.ts";
import { SCORED_QUEUES } from "./recap.ts";

export interface FillDeps {
  rows(): Promise<MatchRow[]>;
  events: EventStore;
  /** PUUIDs of people with recaps on. */
  on(): Set<string>;
  match(matchId: string): Promise<MatchRecap | null>;
  /** The events to keep, for these players. */
  read(recap: MatchRecap, puuids: string[]): MatchEvents | null;
  /** Fills the log rows' own gaps from the same answer. */
  fillLog(recap: MatchRecap, puuids: Set<string>): Promise<void>;
}

/** Returns a step that handles one match, newest first, and says whether there may be more. A match that fails isn't tried again until a restart. */
export function createEventFill(deps: FillDeps): () => Promise<boolean> {
  const tried = new Set<string>();
  let done = 0;
  return async () => {
    const on = deps.on();
    const have = await deps.events.ids();
    const players = new Map<string, string[]>();
    const rows = (await deps.rows()).filter((r) => on.has(r.puuid) && SCORED_QUEUES.includes(r.queue) && !have.has(r.matchId) && !tried.has(r.matchId)).sort((a, b) => b.at.localeCompare(a.at));
    for (const r of rows) players.set(r.matchId, [...(players.get(r.matchId) ?? []), r.puuid]);
    const next = [...players][0];
    if (!next) {
      if (done) log.info("older matches: round events filled in", { matches: done });
      done = 0;
      return false;
    }
    const [matchId, puuids] = next;
    tried.add(matchId);
    try {
      const recap = await deps.match(matchId);
      const events = recap && deps.read(recap, puuids);
      if (recap && events) {
        await deps.events.save(events);
        await deps.fillLog(recap, new Set(puuids));
        done++;
      }
    } catch (err) {
      log.info("an older match's rounds couldn't be read", { match: matchId.slice(0, 8), error: err });
    }
    return true;
  };
}
