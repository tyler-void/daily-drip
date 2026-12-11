// Flick: the reaction game in the web app's countdown box. A square of the day lights at a random moment and
// the player clicks it; a round is five flicks, scored by their average in milliseconds. This keeps each
// player's best round of the day and the crew's best, so the box can show both.
//
// Kept in memory: the board is a bit of fun for one day (it rolls over at 00:00 UTC, with the shop), so a
// restart losing it costs little and the state file stays about the shop.

export type FlickView = {
  /** This player's best round today, in ms, or null. */
  mine: number | null;
  /** The crew's best round today and who flicked it, or null. */
  crew: { name: string; ms: number } | null;
};

/** The fastest believable average: human reactions to a visual cue sit around 200 ms, very rarely under 150. */
export const FLICK_MIN_MS = 120;
export const FLICK_MAX_MS = 2000;
const SUBMIT_GAP_MS = 2000;

export function makeFlick(nameOf: (userId: string) => string | null, now: () => number = Date.now) {
  let day = "";
  let best = new Map<string, number>();
  const lastSubmit = new Map<string, number>();
  const roll = () => {
    const today = new Date(now()).toISOString().slice(0, 10);
    if (today !== day) {
      day = today;
      best = new Map();
      lastSubmit.clear();
    }
  };
  const view = (userId: string): FlickView => {
    roll();
    let top: [string, number] | null = null;
    for (const [id, ms] of best) if (!top || ms < top[1]) top = [id, ms];
    return { mine: best.get(userId) ?? null, crew: top ? { name: nameOf(top[0]) ?? "?", ms: top[1] } : null };
  };
  return {
    view,
    /** Record a round's average; null if it isn't a believable whole number of ms or comes too soon after the last. */
    submit(userId: string, ms: unknown): FlickView | null {
      roll();
      if (typeof ms !== "number" || !Number.isInteger(ms) || ms < FLICK_MIN_MS || ms > FLICK_MAX_MS) return null;
      const at = now();
      if (at - (lastSubmit.get(userId) ?? -Infinity) < SUBMIT_GAP_MS) return null;
      lastSubmit.set(userId, at);
      const prev = best.get(userId);
      if (prev === undefined || ms < prev) best.set(userId, ms);
      return view(userId);
    },
  };
}

export type Flick = ReturnType<typeof makeFlick>;
