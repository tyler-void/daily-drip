import { describe, expect, test } from "bun:test";
import { createLock } from "../src/lock.ts";
import type { Notifier } from "../src/notify/notifier.ts";
import { postShop, postStoredNight, SEND_RETRY_DELAYS_MS, withRetries } from "../src/post.ts";
import type { ShopOffer, ShopSnapshot } from "../src/shop.ts";
import { emptyState } from "../src/state.ts";

const offer = (name: string): ShopOffer => ({ levelUuid: name, name, iconUrl: null, vp: 1775, tier: null });
const snapshot = (hash = "today"): ShopSnapshot => ({
  fetchedAt: "",
  expiresAt: "2026-11-24T00:00:00.000Z",
  offers: [offer("Reaver Vandal"), offer("Prime Classic")],
  hash,
});

const nightOffer = (name: string) => ({ ...offer(name), discountedVp: 1136, percent: 36 });
const NIGHT = { expiresAt: "2099-12-28T23:59:59.000Z", offers: [nightOffer("Cryostasis Classic"), nightOffer("Bolt Frenzy")] };

function setup(sendFailures = 0, nightFailures = 0) {
  const state = emptyState();
  const sent: Array<{ snapshot: ShopSnapshot; hits: ShopOffer[] }> = [];
  const nights: Array<{ names: string[]; hits: string[] }> = [];
  let nightFails = nightFailures;
  const sleeps: number[] = [];
  let saves = 0;
  let failures = sendFailures;
  const notifier: Notifier = {
    sendShop: async (snap, hits) => {
      if (failures > 0) {
        failures--;
        throw new Error("Discord 503");
      }
      sent.push({ snapshot: snap, hits });
    },
    sendNight: async (night, hits) => {
      if (nightFails > 0) {
        nightFails--;
        throw new Error("Discord 503");
      }
      nights.push({ names: night.offers.map((o) => o.name), hits: hits.map((h) => h.name) });
    },
    sendAlert: async () => {},
  };
  const deps = {
    state,
    save: async () => {
      saves++;
    },
    withLock: createLock(),
    fetchShop: async () => snapshot(),
    notifier,
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  };
  return { deps, state, sent, nights, sleeps, saves: () => saves };
}

test("posts a new shop with the wishlist hits, then records it as sent", async () => {
  const s = setup();
  s.state.wishlist = ["reaver"];
  await postShop(s.deps);
  expect(s.sent).toHaveLength(1);
  expect(s.sent[0]?.hits.map((h) => h.name)).toEqual(["Reaver Vandal"]);
  expect(s.state.lastSentHash).toBe("today");
  expect(s.saves()).toBe(1);
});

test("a shop that was already sent is not posted again (restart on the same day)", async () => {
  const s = setup();
  s.state.lastSentHash = "today";
  await postShop(s.deps);
  expect(s.sent).toHaveLength(0);
});

test("a failed send is retried with backoff before giving up", async () => {
  const s = setup(2);
  await postShop(s.deps);
  expect(s.sent).toHaveLength(1);
  expect(s.sleeps).toEqual([5_000, 15_000]);
});

test("after 3 retries the run fails, and lastSentHash stays unchanged so the next run resends", async () => {
  const s = setup(4);
  await expect(postShop(s.deps)).rejects.toThrow("Discord 503");
  expect(s.sleeps).toEqual(SEND_RETRY_DELAYS_MS);
  expect(s.state.lastSentHash).toBeNull();
});

test("withRetries returns the first success", async () => {
  let calls = 0;
  const result = await withRetries(
    async () => {
      calls++;
      if (calls < 2) throw new Error("once");
      return "ok";
    },
    [1, 1],
    async () => {},
  );
  expect(result).toBe("ok");
  expect(calls).toBe(2);
});

describe("the Night Market", () => {
  const withNight = (night: ShopSnapshot["night"]) => async () => ({ ...snapshot(), night });

  test("is posted once, after the daily shop, with the wishlist hits in it", async () => {
    const s = setup();
    s.state.wishlist = ["cryostasis"];
    s.deps.fetchShop = withNight(NIGHT);
    await postShop(s.deps);
    expect(s.sent).toHaveLength(1);
    expect(s.nights).toEqual([{ names: ["Cryostasis Classic", "Bolt Frenzy"], hits: ["Cryostasis Classic"] }]);
    // The next run (or a restart) sees the same night market: nothing more.
    await postShop(s.deps);
    expect(s.nights).toHaveLength(1);
  });

  test("is posted while the daily shop was already sent (the night market opened mid-day)", async () => {
    const s = setup();
    s.state.lastSentHash = "today";
    s.deps.fetchShop = withNight(NIGHT);
    await postShop(s.deps);
    expect(s.sent).toHaveLength(0);
    expect(s.nights).toHaveLength(1);
  });

  test("a new night market is posted again; the end time drifting between fetches is not new", async () => {
    const s = setup();
    s.deps.fetchShop = withNight(NIGHT);
    await postShop(s.deps);
    s.deps.fetchShop = withNight({ ...NIGHT, expiresAt: "2099-12-28T23:59:58.512Z" });
    await postShop(s.deps);
    expect(s.nights).toHaveLength(1);
    s.deps.fetchShop = withNight({ ...NIGHT, offers: [nightOffer("Prime Vandal")] });
    await postShop(s.deps);
    expect(s.nights.map((n) => n.names)).toEqual([["Cryostasis Classic", "Bolt Frenzy"], ["Prime Vandal"]]);
  });

  test("a failed post does not fail the run, and the next run tries again", async () => {
    const s = setup(0, 4);
    s.deps.fetchShop = withNight(NIGHT);
    await postShop(s.deps);
    expect(s.sent).toHaveLength(1);
    expect(s.nights).toHaveLength(0);
    expect(s.state.lastNightSent ?? null).toBeNull();
    await postShop(s.deps);
    expect(s.nights).toHaveLength(1);
  });

  test("one in a stored snapshot is posted at startup without a fetch, once", async () => {
    const s = setup();
    let fetched = 0;
    s.deps.fetchShop = async () => { fetched++; return snapshot(); };
    await postStoredNight(s.deps, { ...snapshot(), night: NIGHT });
    await postStoredNight(s.deps, { ...snapshot(), night: NIGHT });
    expect(fetched).toBe(0);
    expect(s.sent).toHaveLength(0);
    expect(s.nights).toHaveLength(1);
  });

  test("an ended or absent night market is not posted", async () => {
    const s = setup();
    s.deps.fetchShop = withNight({ ...NIGHT, expiresAt: "2020-01-01T00:00:00.000Z" });
    await postShop(s.deps);
    s.deps.fetchShop = withNight(null);
    await postShop(s.deps);
    expect(s.nights).toHaveLength(0);
  });
});
