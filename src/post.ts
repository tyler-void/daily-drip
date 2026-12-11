// One scheduled run: fetch the shop and post it, unless this exact shop was already sent
// (spec: Schedule & notifications). Everything happens under the run lock.

import type { WithLock } from "./lock.ts";
import { log } from "./log.ts";
import type { Notifier } from "./notify/notifier.ts";
import { nightKey, type ShopSnapshot } from "./shop.ts";
import type { State } from "./state.ts";
import { matchWishlist } from "./wishlist.ts";

/** Spec: a failed Discord send is retried 3 times with backoff (discord.js handles 429s itself). */
export const SEND_RETRY_DELAYS_MS = [5_000, 15_000, 45_000];

/** What a post reads and writes: the owner's state, or a member's record. */
export interface PostState {
  lastSentHash: string | null;
  lastNightSent?: string | null;
  wishlist: string[] | null;
}

export interface PostDeps<S extends PostState = State> {
  state: S;
  save: (state: S) => Promise<void>;
  withLock: WithLock;
  /** fetchShop with its dependencies. */
  fetchShop: () => Promise<ShopSnapshot>;
  notifier: Notifier;
  /** Runs after every successful fetch, e.g. reloading the autocomplete skin list. */
  afterFetch?: () => Promise<void>;
  sleep?: (ms: number) => Promise<void>;
}

export async function postShop<S extends PostState>(deps: PostDeps<S>): Promise<ShopSnapshot> {
  return deps.withLock(async () => {
    const snapshot = await deps.fetchShop();
    await deps.afterFetch?.();
    if (snapshot.hash === deps.state.lastSentHash) {
      log.info("this shop was already sent; nothing to post");
    } else {
      const hits = matchWishlist(snapshot.offers, deps.state.wishlist ?? []);
      await withRetries(() => deps.notifier.sendShop(snapshot, hits), SEND_RETRY_DELAYS_MS, deps.sleep);
      // Spec: lastSentHash is written only after Discord accepts the message.
      deps.state.lastSentHash = snapshot.hash;
      await deps.save(deps.state);
      log.info("shop posted", { offers: snapshot.offers.map((o) => o.name), wishlistHits: hits.map((h) => h.name) });
    }
    await postNight(deps, snapshot);
    return snapshot;
  });
}

/**
 * A night market already in a stored snapshot, posted without fetching: at startup, so one fetched
 * before a restart (or before this feature) goes out now rather than after the next reset.
 */
export async function postStoredNight<S extends PostState>(deps: Pick<PostDeps<S>, "state" | "save" | "withLock" | "notifier" | "sleep">, snapshot: ShopSnapshot | null | undefined): Promise<void> {
  if (!snapshot?.night) return;
  await deps.withLock(() => postNight(deps, snapshot));
}

/**
 * The Night Market, once per night market (spec: Night Market). Best-effort: the daily shop is already
 * posted, so a failure here is logged and the next run tries again (lastNightSent is written only once
 * Discord accepts the post).
 */
async function postNight<S extends PostState>(deps: Pick<PostDeps<S>, "state" | "save" | "notifier" | "sleep">, snapshot: ShopSnapshot): Promise<void> {
  const night = snapshot.night;
  if (!night?.offers.length || Date.parse(night.expiresAt) <= Date.now()) return;
  const key = nightKey(night);
  if (key === deps.state.lastNightSent) return;
  try {
    const hits = matchWishlist(night.offers, deps.state.wishlist ?? []);
    await withRetries(() => deps.notifier.sendNight(night, hits), SEND_RETRY_DELAYS_MS, deps.sleep);
    deps.state.lastNightSent = key;
    await deps.save(deps.state);
    log.info("night market posted", { offers: night.offers.map((o) => o.name), wishlistHits: hits.map((h) => h.name) });
  } catch (err) {
    log.warn("could not post the night market; the next run tries again", { error: err });
  }
}

export async function withRetries<T>(fn: () => Promise<T>, delaysMs: number[], sleep = defaultSleep): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const delay = delaysMs[attempt];
      if (delay === undefined) throw err;
      log.warn("send failed; retrying", { inSeconds: delay / 1000, error: err });
      await sleep(delay);
    }
  }
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
