// data/state.json (spec: Storage & secrets). Mode 0600, written atomically via temp file + rename.

import { readFile, rename } from "node:fs/promises";
import type { AccountRegistry } from "./accounts.ts";
import type { Roster } from "./roster.ts";
import type { CookieJar } from "./cookies.ts";
import { errorCode, writeFileAtomic } from "./files.ts";
import { log } from "./log.ts";
import type { ShopSnapshot } from "./shop.ts";

export interface State {
  version: 1;
  /** Riot's latest rotated cookies, and the hash of the cookie-file contents they started from. */
  cookie: { jar: CookieJar; sourceHash: string } | null;
  puuid: string | null;
  shard: string | null;
  /** The latest shop; `/shop` answers from it while it has not expired. */
  snapshot: ShopSnapshot | null;
  /** Managed with /wishlist. null until set: then config/wishlist.json is imported once. */
  wishlist: string[] | null;
  lastSentHash: string | null;
  /** The night market already posted (nightKey), so each one is posted once. */
  lastNightSent?: string | null;
  lastSuccessAt: string | null;
  /** One per alert, so each is sent once; a successful run clears them all. */
  flags: AlertFlags;
  /** Who may use the bot, and which Riot account each Discord user linked. Keyed by Discord user id. */
  accounts: AccountRegistry;
  /** Match recaps (Match Recap Spec): the roster and what was posted. No token or session is kept here. */
  recap: RecapState;
}

export interface PostedMatch {
  matchId: string;
  messageId: string;
  postedAt: string;
  /** Tracked PUUIDs whose RR change wasn't known yet when it was posted. */
  rrPending: string[];
  /** Everyone tracked in the match, to rebuild the message when RR arrives. */
  tracked: string[];
  /** Linked friends shown beside them, who haven't turned recaps on (never pinged, no RR). */
  friends?: string[];
  late: boolean;
}

export interface RecapState {
  roster: Roster;
  /** Newest first, at most MAX_POSTED_MATCHES. */
  postedMatches: PostedMatch[];
  /** Per PUUID, the newest match already looked at, so a poll only looks at newer ones. */
  lastSeenMatch: Record<string, string>;
}

export const MAX_POSTED_MATCHES = 500;

export const emptyRecapState = (): RecapState => ({ roster: {}, postedMatches: [], lastSeenMatch: {} });

export interface AlertFlags {
  cookieDeadNotified: boolean;
  blockedNotified: boolean;
  badClaimsNotified: boolean;
  deadManNotified: boolean;
}

export const noAlerts = (): AlertFlags => ({ cookieDeadNotified: false, blockedNotified: false, badClaimsNotified: false, deadManNotified: false });

export const DEFAULT_STATE_FILE = "data/state.json";
export const SPIKE_JAR_FILE = "data/spike-jar.json";

export function emptyState(): State {
  return {
    version: 1,
    cookie: null,
    puuid: null,
    shard: null,
    snapshot: null,
    wishlist: null,
    lastSentHash: null,
    lastNightSent: null,
    lastSuccessAt: null,
    flags: noAlerts(),
    accounts: {},
    recap: emptyRecapState(),
  };
}

export async function loadState(path = DEFAULT_STATE_FILE): Promise<State> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch (err) {
    if (errorCode(err) === "ENOENT") return emptyState();
    throw err;
  }
  try {
    const saved = JSON.parse(raw) as Partial<State>;
    const empty = emptyState();
    // A state file from before the registry has no `accounts`; it starts empty and main adds the owner.
    return {
      ...empty,
      ...saved,
      flags: { ...empty.flags, ...saved.flags },
      accounts: { ...saved.accounts },
      // A state file from before recaps has no `recap`; it starts empty.
      recap: { ...emptyRecapState(), ...saved.recap },
    };
  } catch {
    // Atomic writes make this unlikely. Keep the bad file for inspection and fall back to the cookie file.
    const aside = `${path}.corrupt-${Date.now()}`;
    await rename(path, aside);
    log.warn("state file was not valid JSON; moved it aside and starting from the cookie file", { movedTo: aside });
    return emptyState();
  }
}

export async function saveState(state: State, path = DEFAULT_STATE_FILE): Promise<void> {
  await writeFileAtomic(path, JSON.stringify(state, null, 2), 0o600);
}

/**
 * One-time import of the spike's rotated jar, so the first real run does not fall back
 * to the older pasted cookie. Only when the state has no jar yet and the spike started
 * from the same cookie file. The spike file is renamed afterwards so it is not reused.
 */
export async function importSpikeJar(state: State, sourceHash: string, spikePath = SPIKE_JAR_FILE): Promise<boolean> {
  if (state.cookie) return false;
  let saved: { sourceHash?: unknown; jar?: unknown };
  try {
    saved = JSON.parse(await readFile(spikePath, "utf8"));
  } catch {
    return false;
  }
  if (saved.sourceHash !== sourceHash || typeof saved.jar !== "object" || saved.jar === null) return false;
  state.cookie = { jar: saved.jar as CookieJar, sourceHash };
  await rename(spikePath, `${spikePath}.imported`);
  return true;
}
