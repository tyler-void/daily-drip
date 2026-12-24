import { expect, test } from "bun:test";
import type { CommandDeps, UserShop } from "../src/commands.ts";
import { SHOP_WISH_MENU } from "../src/notify/discord.ts";
import { createPanel, PANEL_IDS, panelMessage, type PanelView, wishlistEntry, wishlistView } from "../src/panel.ts";
import type { RecapActions } from "../src/recapCommands.ts";
import type { Roster } from "../src/roster.ts";

const OWNER = "100000000000000001";
const FRIEND = "200000000000000002";
const STRANGER = "999999999999999999";
const NOW = Date.parse("2026-12-02T12:00:00Z");

const base: PanelView = {
  isOwner: false, linking: true, recaps: true, canFollow: true,
  account: { kind: "member", riotName: "Friend#0001" }, recap: null, wishlist: 2,
  shopChannelId: "111", recapChannelId: "222", now: NOW,
};
const labels = (v: PanelView) =>
  panelMessage(v).components.flatMap((r) => r.components.map((c) => (c.toJSON() as { label?: string; placeholder?: string }).label ?? (c.toJSON() as { placeholder?: string }).placeholder));

test("a linked member: their account, shop and wishlist; shop, wishlist, preview, recaps and unlink", () => {
  const m = panelMessage(base);
  expect(m.flags).toBeTruthy();
  const fields = m.embeds[0]!.fields!.map((f) => `${f.name}: ${f.value}`).join("\n");
  expect(fields).toContain("**Friend#0001** · linked");
  expect(fields).toContain("<#111>");
  expect(fields).toContain("2 of 25");
  expect(labels(base)).toEqual(["🛒 My shop", "♥ Wishlist", "▶ Preview a skin", "❓ How it works", "📖 Legend", "Turn recaps on", "Keep me out", "👥 Who gets recaps", "🔄 Link again", "Unlink", "👀 See someone's shop…"]);
});

test("someone not linked: a Link button and Follow my Riot ID; shop and wishlist disabled", () => {
  const v: PanelView = { ...base, account: { kind: "none", riotName: null }, wishlist: null };
  expect(labels(v)).toEqual(["🛒 My shop", "♥ Wishlist", "▶ Preview a skin", "❓ How it works", "📖 Legend", "🔗 Link Riot account", "Follow my Riot ID", "👥 Who gets recaps", "👀 See someone's shop…"]);
  const shopButton = panelMessage(v).components[0]!.components[0]!.toJSON() as { disabled?: boolean };
  expect(shopButton.disabled).toBe(true);
});

test("recaps on show the trigger; a follower can stop following; the owner gets the remove menu", () => {
  expect(labels({ ...base, recap: { tier: "linked", enabled: true, trigger: "poll", riotName: null } })).toContain("Trigger: every 20 min");
  expect(labels({ ...base, recap: { tier: "linked", enabled: true, trigger: "presence", riotName: null } })).toContain("Recaps: on");
  const follower: PanelView = { ...base, account: { kind: "none", riotName: null }, wishlist: null, recap: { tier: "followed", enabled: true, trigger: "presence", riotName: "Pal#1" } };
  expect(labels(follower)).toContain("Stop following");
  expect(panelMessage(follower).embeds[0]!.fields!.find((f) => f.name === "Match recaps")!.value).toContain("following **Pal#1**");
  expect(labels({ ...base, isOwner: true, account: { kind: "owner", riotName: "Me#1" } })).toContain("Owner: remove someone's recaps…");
  expect(labels({ ...base, recaps: false })).toEqual(["🛒 My shop", "♥ Wishlist", "▶ Preview a skin", "❓ How it works", "📖 Legend", "🔄 Link again", "Unlink", "👀 See someone's shop…"]);
});

test("the wishlist view: the list, a remove menu with every entry, add and clear", () => {
  const v = wishlistView(["Reaver", "Prime Vandal"], [], "Added **Reaver**.");
  expect(v.content.split("\n")[0]).toBe("✓ Added **Reaver**.");
  const json = v.components.map((r) => r.toJSON()) as { components: { options?: { value: string }[]; label?: string; max_values?: number }[] }[];
  expect(json[0]!.components[0]!.options!.map((o) => o.value)).toEqual(["Reaver", "Prime Vandal"]);
  expect(json[0]!.components[0]!.max_values).toBe(2);
  expect(json[1]!.components.map((c) => c.label)).toEqual(["➕ Add a skin", "Clear"]);
  expect(wishlistView([], []).components).toHaveLength(1);
});

test("a typed wishlist entry: an exact skin name takes the catalog's spelling; part of a name matches every skin with it", () => {
  const skins = [{ name: "Reaver Vandal" }, { name: "Reaver Sheriff" }, { name: "Prime Vandal" }];
  expect(wishlistEntry("reaver vandal", skins)).toEqual({ entry: "Reaver Vandal", matches: 1 });
  expect(wishlistEntry(" Reaver ", skins)).toEqual({ entry: "Reaver", matches: 2 });
  expect(wishlistEntry("Kuronami", skins)).toEqual({ entry: "Kuronami", matches: 0 });
});

// ---------- interactions ----------

function shop(entries: string[] = []): UserShop & { wishlist: string[] } {
  const s = {
    wishlist: entries,
    currentSnapshot: () => null,
    runShop: async () => ({ fetchedAt: "", expiresAt: "", hash: "", offers: [] }),
    getWishlist: () => s.wishlist,
    setWishlist: async (e: string[]) => void (s.wishlist = e),
  };
  return s;
}

function setup(roster: Roster = {}) {
  const friendShop = shop();
  const ownerShop = shop();
  const commands: CommandDeps = {
    ownerId: OWNER,
    cookieFile: "",
    currentSnapshot: () => null,
    runShop: ownerShop.runShop,
    getWishlist: ownerShop.getWishlist,
    setWishlist: ownerShop.setWishlist,
    storeSkins: () => [{ name: "Reaver Vandal", weapon: "Vandal" }, { name: "Reaver Knife", weapon: "Melee" }, { name: "Prime Vandal", weapon: "Vandal" }],
    members: { shopFor: (id) => (id === FRIEND ? friendShop : null), startLink: () => ({ ok: true, value: { url: "https://x" } }), finishLink: async () => ({ ok: true, value: { riotName: null } }), unlink: async () => ({ ok: true, value: undefined }) },
  };
  const calls: string[] = [];
  const recap = {
    on: async (id: string) => (calls.push(`on:${id}`), "Recaps are on."),
    off: async (id: string) => (calls.push(`off:${id}`), "Recaps are off."),
    trigger: async (id: string, mode: string) => (calls.push(`trigger:${id}:${mode}`), "Trigger changed."),
  } as unknown as RecapActions;
  const panel = createPanel({
    commands,
    recap,
    roster: () => roster,
    standing: (id) => (id === OWNER ? { kind: "owner", puuid: "p-owner" } : id === FRIEND ? { kind: "member", puuid: "p-friend" } : { kind: "none" }),
    riotNameOf: () => null,
    canFollow: true,
    help: () => ({ linking: true, recaps: true, shopChannelId: "111", recapChannelId: "222" }),
    announce: async () => {},
    now: () => NOW,
  });
  return { panel, friendShop, ownerShop, calls };
}

type Kind = "command" | "button" | "string" | "modal";
function fake(kind: Kind, userId: string, customId: string, extra: Record<string, unknown> = {}) {
  const events: { kind: string; options?: any }[] = [];
  const rec = (k: string) => async (o?: unknown) => void events.push({ kind: k, options: o });
  const i = {
    user: { id: userId, username: "u" },
    commandName: kind === "command" ? customId : undefined,
    customId,
    isChatInputCommand: () => kind === "command",
    isButton: () => kind === "button",
    isStringSelectMenu: () => kind === "string",
    isUserSelectMenu: () => false,
    isModalSubmit: () => kind === "modal",
    isFromMessage: () => true,
    reply: rec("reply"),
    update: rec("update"),
    deferUpdate: rec("deferUpdate"),
    followUp: rec("followUp"),
    showModal: rec("modal"),
    deferReply: rec("defer"),
    editReply: rec("edit"),
    ...extra,
  };
  return { i: i as never, events };
}

test("/drip answers with the panel, privately", async () => {
  const x = setup();
  const { i, events } = fake("command", FRIEND, "drip");
  await x.panel.onInteraction(i);
  expect(events[0]?.kind).toBe("reply");
  expect(events[0]?.options.embeds[0].title).toBe("daily-drip");
});

test("a recap toggle calls the action and redraws the panel with what changed", async () => {
  const x = setup({ [FRIEND]: { discordUserId: FRIEND, tier: "linked", enabled: true, trigger: "presence", puuid: "p", riotName: null, region: null, addedAt: "" } });
  const { i, events } = fake("button", FRIEND, PANEL_IDS.trigger);
  await x.panel.onInteraction(i);
  expect(x.calls).toEqual([`trigger:${FRIEND}:poll`]);
  expect(events[0]?.kind).toBe("update");
  expect(events[0]?.options.embeds[0].description).toContain("✓ Trigger changed.");
});

test("the wishlist form adds to the person's own list and redraws it", async () => {
  const x = setup();
  const { i, events } = fake("modal", FRIEND, PANEL_IDS.wlModal, { fields: { getTextInputValue: () => "reaver vandal" } });
  await x.panel.onInteraction(i);
  expect(x.friendShop.wishlist).toEqual(["Reaver Vandal"]);
  expect(x.ownerShop.wishlist).toEqual([]);
  expect(events.map((e) => e.kind)).toEqual(["deferUpdate", "edit"]);
  expect(events[1]?.options.content).toContain("✓ Added **Reaver Vandal**.");
});

test("the menu under someone's shop adds the skin to the clicker's own wishlist; strangers are told to link", async () => {
  const x = setup();
  const friend = fake("string", FRIEND, SHOP_WISH_MENU, { values: ["Reaver Vandal"] });
  await x.panel.onInteraction(friend.i);
  expect(x.friendShop.wishlist).toEqual(["Reaver Vandal"]);
  expect(friend.events[0]?.options.content).toContain("Added **Reaver Vandal**");
  const stranger = fake("string", STRANGER, SHOP_WISH_MENU, { values: ["Reaver Vandal"] });
  await x.panel.onInteraction(stranger.i);
  expect(stranger.events[0]?.options.content).toContain("/drip");
});

test("removing wishlist entries from the menu, and unlinking only after a confirm", async () => {
  const x = setup();
  x.friendShop.wishlist = ["A", "B", "C"];
  const rm = fake("string", FRIEND, PANEL_IDS.wlRemove, { values: ["A", "C"] });
  await x.panel.onInteraction(rm.i);
  expect(x.friendShop.wishlist).toEqual(["B"]);
  const unlink = fake("button", FRIEND, PANEL_IDS.unlink);
  await x.panel.onInteraction(unlink.i);
  expect(unlink.events[0]?.options.content).toContain("Unlink your Riot account?");
  expect(JSON.stringify(unlink.events[0]?.options.components)).toContain(PANEL_IDS.unlinkYes);
});

test("📖 Legend answers with the legend card, only for the person who asked", async () => {
  const x = setup();
  const { i, events } = fake("button", STRANGER, PANEL_IDS.legend, { deferReply: async (o: unknown) => void events.push({ kind: "defer", options: o }) });
  await x.panel.onInteraction(i);
  expect(events[0]?.kind).toBe("defer");
  expect(events[0]?.options.flags).toBeTruthy();
  expect(events[1]?.options.files?.[0]?.name).toBe("legend.png");
}, 60_000);

test("the add form: several matches offer a pick (one skin, or all of them); one match adds that skin; the pick adds what was chosen", async () => {
  const x = setup();
  const several = fake("modal", FRIEND, PANEL_IDS.wlModal, { fields: { getTextInputValue: () => "reaver" } });
  await x.panel.onInteraction(several.i);
  expect(x.friendShop.wishlist).toEqual([]);
  expect(several.events[1]?.options.content).toContain('**2** skins match "reaver"');
  const options = JSON.stringify(several.events[1]?.options.components);
  for (const want of ['"value":"all:reaver"', '"value":"Reaver Knife"', '"value":"Reaver Vandal"']) expect(options).toContain(want);

  const pickOne = fake("string", FRIEND, PANEL_IDS.wlPick, { values: ["Reaver Knife"] });
  await x.panel.onInteraction(pickOne.i);
  const pickAll = fake("string", FRIEND, PANEL_IDS.wlPick, { values: ["all:reaver"] });
  await x.panel.onInteraction(pickAll.i);
  expect(x.friendShop.wishlist).toEqual(["Reaver Knife", "reaver"]);

  const one = fake("modal", FRIEND, PANEL_IDS.wlModal, { fields: { getTextInputValue: () => "prime van" } });
  await x.panel.onInteraction(one.i);
  expect(x.friendShop.wishlist).toEqual(["Reaver Knife", "reaver", "Prime Vandal"]);
}, 60_000);

test("the skin picker: a gun, then its skins a page at a time, with line and rarity; picking adds it", async () => {
  const { pickerRows, browseSkins } = await import("../src/panel.ts");
  const skin = (name: string, weapon: string, line: string) => ({ name, weapon, icon: null, tier: "t", collection: line, video: null, level: 1, levelItem: null, levelVideo: null });
  const catalog = { skins: Object.fromEntries([...Array.from({ length: 30 }, (_, n) => [`v${n}`, skin(`Vandal ${String(n).padStart(2, "0")}`, "Vandal", "Line")]), ["k", skin("Reaver Knife", "Melee", "Reaver")]]), tiers: { t: { name: "Premium", color: "fff" } } } as never;
  const skins = browseSkins(catalog);
  const json = (rows: ReturnType<typeof pickerRows>) => rows.map((r) => r.toJSON());
  const start = json(pickerRows(skins, null, 0));
  expect((start[0]!.components[0] as { options: { value: string }[] }).options.map((o) => o.value)).toEqual(["Melee", "Vandal"]);
  const page2 = json(pickerRows(skins, "Vandal", 1));
  const menu = page2[1]!.components[0] as { custom_id: string; options: { label: string; description: string }[] };
  expect(menu.custom_id).toBe("drip:wl:skin|1|Vandal");
  expect(menu.options.map((o) => o.label)).toEqual(["Vandal 25", "Vandal 26", "Vandal 27", "Vandal 28", "Vandal 29"]);
  expect(menu.options[0]!.description).toBe("Line · Premium");
  const nav = page2[2]!.components as { custom_id: string; disabled?: boolean }[];
  expect(nav.map((b) => [b.custom_id, Boolean(b.disabled)])).toEqual([["drip:wl:pg|0|Vandal", false], ["drip:wl:pg|2|Vandal", true], ["drip:wl:search", false], ["drip:wl:back", false]]);

  const x = setup();
  const pick = fake("string", FRIEND, "drip:wl:skin|0|Melee", { values: ["Reaver Knife"] });
  await x.panel.onInteraction(pick.i);
  expect(x.friendShop.wishlist).toEqual(["Reaver Knife"]);
}, 60_000);

test("the three states of recaps say what each one means, and each can be changed in one press", () => {
  const recaps = (v: PanelView) => panelMessage(v).embeds[0]!.fields!.find((f) => /recaps/i.test(f.name))!.value;
  const linked = (enabled: boolean): PanelView => ({ ...base, recap: { tier: "linked", enabled, trigger: "presence", riotName: null } });
  expect(recaps(base)).toContain("Only in friends' matches");
  expect(recaps(base)).toContain("without a ping");
  expect(labels(base)).toContain("Keep me out");
  expect(recaps(linked(false))).toContain("aren't shown in friends' recaps either");
  expect(labels(linked(false))).toContain("Recaps: off");
  expect(recaps(linked(true))).not.toContain("friends");
  for (const v of [base, linked(true), linked(false), { ...base, account: { kind: "member", riotName: "Friend#0001", dead: true } } as PanelView]) for (const r of panelMessage(v).components) expect(r.components.length).toBeLessThanOrEqual(5);
});
