import { describe, expect, test } from "bun:test";
import { MessageFlags } from "discord.js";
import type { StoreSkin } from "../src/catalog.ts";
import { type CommandDeps, type CommandInteraction, handleShopCommand, listText } from "../src/commands.ts";
import { CookieDeadError, UnexpectedResponseError } from "../src/riot/auth.ts";
import type { ShopSnapshot } from "../src/shop.ts";

const OWNER = "123456789012345678";
const STRANGER = "999999999999999999";
const NOW = Date.parse("2026-11-23T12:00:00Z");

const snapshot = (expiresAt: string, names = ["Imperium Vandal"]): ShopSnapshot => ({
  fetchedAt: "2026-11-23T03:00:00.000Z",
  expiresAt,
  hash: "h",
  offers: names.map((name, i) => ({ levelUuid: `uuid-${i}`, name, iconUrl: null, vp: 2175, tier: null })),
});

// Sorted by name, as storeSkins() returns them.
const SKINS: StoreSkin[] = [
  { name: "Imperium Vandal", weapon: "Vandal" },
  { name: "Prime Classic", weapon: "Classic" },
  { name: "Prime Vandal", weapon: "Vandal" },
  { name: "Reaver Karambit", weapon: "Melee" },
  { name: "Reaver Sheriff", weapon: "Sheriff" },
  { name: "Reaver Vandal", weapon: "Vandal" },
];

type Events = Array<{ kind: string; options?: any }>;

function fakeInteraction(userId = OWNER) {
  const events: Events = [];
  const interaction: CommandInteraction = {
    user: { id: userId },
    reply: async (options) => events.push({ kind: "reply", options }),
    deferReply: async (options) => events.push({ kind: "defer", options }),
    editReply: async (options) => events.push({ kind: "edit", options }),
  };
  return { interaction, events };
}

type TestDeps = CommandDeps & { runs: number; saved: string[][]; wishlist: string[] };

function deps(overrides: Partial<CommandDeps> = {}): TestDeps {
  const d: TestDeps = {
    runs: 0,
    saved: [] as string[][],
    wishlist: [] as string[],
    ownerId: OWNER,
    cookieFile: "config/riot-cookie",
    currentSnapshot: (): ShopSnapshot | null => null,
    runShop: async () => {
      d.runs++;
      return snapshot("2026-11-24T00:00:00.000Z", ["Fresh Skin"]);
    },
    getWishlist: () => d.wishlist,
    setWishlist: async (entries: string[]) => {
      d.saved.push(entries);
      d.wishlist = entries;
    },
    storeSkins: () => SKINS,
    now: () => NOW,
    ...overrides,
  };
  return d;
}

// ---------- /shop ----------

describe("/shop", () => {
  test("anyone but the owner gets a private refusal and no run", async () => {
    const { interaction, events } = fakeInteraction(STRANGER);
    const d = deps();
    await handleShopCommand(interaction as CommandInteraction, d);
    expect(events).toEqual([{ kind: "reply", options: { content: "Sorry, this bot only answers its owner.", flags: MessageFlags.Ephemeral } }]);
    expect(d.runs).toBe(0);
  });

  test("a snapshot that has not expired is answered at once, without calling Riot", async () => {
    const { interaction, events } = fakeInteraction();
    const d = deps({ currentSnapshot: () => snapshot("2026-11-24T00:00:00.000Z") });
    await handleShopCommand(interaction, d);
    expect(d.runs).toBe(0);
    expect(events).toHaveLength(1);
    expect(events[0]?.options.embeds[0].title).toBe("Imperium Vandal");
  });

  test("an expired snapshot starts a run, deferring first", async () => {
    const { interaction, events } = fakeInteraction();
    const d = deps({ currentSnapshot: () => snapshot("2026-11-23T00:00:00.000Z") });
    await handleShopCommand(interaction, d);
    expect(d.runs).toBe(1);
    expect(events.map((e) => e.kind)).toEqual(["defer", "edit"]);
    expect(events[1]?.options.embeds[0].title).toBe("Fresh Skin");
  });

  test("a dead cookie answers with the steps to replace it", async () => {
    const { interaction, events } = fakeInteraction();
    const runShop = async (): Promise<ShopSnapshot> => {
      throw new CookieDeadError("login redirect");
    };
    await handleShopCommand(interaction, deps({ runShop }));
    expect(events[1]?.options.content).toContain("Riot cookie expired");
  });

  test("other failures answer with the reason, redacted", async () => {
    const { interaction, events } = fakeInteraction();
    const runShop = async (): Promise<ShopSnapshot> => {
      throw new UnexpectedResponseError("E6 storefront returned 500 eyJhbGciOiJIUzI1NiJ9.e30.sig");
    };
    await handleShopCommand(interaction, deps({ runShop }));
    expect(events[1]?.options.content).toBe("Couldn't fetch the shop: E6 storefront returned 500 [jwt]");
  });
});

// ---------- /wishlist ----------

test("an empty wishlist says how to add one", () => {
  expect(listText([], [])).toBe("Your wishlist is empty. Add a skin with the button below, or from the menu under any shop.");
});

test("the list marks entries that are in today's shop", () => {
  expect(listText(["Reaver", "Prime Vandal"], snapshot("2026-11-24T00:00:00.000Z", ["Reaver Vandal"]).offers)).toBe("**Your wishlist** (2/25)\n- Reaver: **in today's shop** (Reaver Vandal)\n- Prime Vandal");
});

describe("shopFor on a test bot without an owner shop", () => {
  const memberShop = { currentSnapshot: () => null, runShop: async () => { throw new Error("x"); }, getWishlist: () => [], setWishlist: async () => {} };
  const deps = (ownerShop: boolean | undefined, linked: boolean) =>
    ({ ownerId: "1", ownerShop, members: { shopFor: (id: string) => (linked && id === "1" ? memberShop : null) } }) as unknown as CommandDeps;

  test("the owner's shop is the owner's own account while the owner shop is on", async () => {
    const { shopFor } = await import("../src/commands.ts");
    const d = deps(true, true);
    expect(shopFor("1", d)).toBe(d);
    const legacy = deps(undefined, true);
    expect(shopFor("1", legacy)).toBe(legacy);
  });

  test("with it off, the owner is served like a member: their linked shop, or none until they link", async () => {
    const { shopFor } = await import("../src/commands.ts");
    expect(shopFor("1", deps(false, true))).toBe(memberShop);
    expect(shopFor("1", deps(false, false))).toBeNull();
  });
});
