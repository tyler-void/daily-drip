// /drip: everyone's private home panel, and the buttons, menus and forms that replaced the old
// commands (/shop, /wishlist, /preview, /link, /unlink, /help and /recap's settings).
//
//   /drip                     the panel: your account, shop, wishlist and recap settings, with buttons
//   ♥ Wishlist                your wishlist, with a menu to remove entries and a form to add one
//   ▶ Preview a skin          a form: any store skin's card and video, at any level, only for you
//   🛒 My shop                your shop now, in the channel (as /shop was)
//   Link / Unlink             Riot's sign-in link and the paste form (src/commands.ts), or unlinking after a confirm
//   Recaps on/off, trigger    src/recapCommands.ts's actions; the panel redraws with what changed
//   Follow my Riot ID / Stop  for people who aren't linked (HenrikDev)
//   ❓ How it works            the how-to; "Post it for everyone" shares it in the channel
//   Owner: remove someone     a user menu
//
// The menus under every shop post (preview a skin, add it to my wishlist) are answered here too.

import {
  ActionRowBuilder,
  type APIEmbed,
  ButtonBuilder,
  ButtonStyle,
  type Client,
  Events,
  type Interaction,
  LabelBuilder,
  type MessageActionRowComponentBuilder,
  MessageFlags,
  ModalBuilder,
  type ModalSubmitInteraction,
  type RepliableInteraction,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} from "discord.js";
import { type CommandDeps, handleLinkCommand, handleShopCommand, handleUnlinkCommand, liveSnapshot, listText, previewSkin, refusal, shopFor } from "./commands.ts";
import { helpEmbed, type HelpInfo, nextReset } from "./help.ts";
import { track } from "./inflight.ts";
import { log } from "./log.ts";
import type { Catalog } from "./catalog.ts";
import { SHOP_PREVIEW_MENU, SHOP_WISH_MENU, shopMessage } from "./notify/discord.ts";
import { renderLegendCard, renderWishlistCard } from "./notify/recapCard.ts";
import { LEGEND_BUTTON } from "./notify/recapMessage.ts";
import type { RecapActions } from "./recapCommands.ts";
import { fill, S } from "./strings.ts";
import type { Roster, RosterEntry, Standing } from "./roster.ts";
import { addEntry, MAX_ENTRIES, removeEntry } from "./wishlist.ts";

export const dripCommand = new SlashCommandBuilder().setName("drip").setDescription("Your daily-drip panel: shop, wishlist, skin previews, match recaps, linking");

const ID = {
  shop: "drip:shop",
  wishlist: "drip:wishlist",
  preview: "drip:preview",
  help: "drip:help",
  legend: LEGEND_BUTTON,
  helpShare: "drip:help:share",
  link: "drip:link",
  unlink: "drip:unlink",
  unlinkYes: "drip:unlink:yes",
  relink: "drip:relink",
  peek: "drip:peek",
  recapOn: "drip:recap:on",
  recapOff: "drip:recap:off",
  trigger: "drip:recap:trigger",
  follow: "drip:recap:follow",
  leave: "drip:recap:leave",
  list: "drip:recap:list",
  remove: "drip:remove",
  wlRemove: "drip:wl:remove",
  wlAdd: "drip:wl:add",
  wlClear: "drip:wl:clear",
  wlModal: "drip:wl:modal",
  wlPick: "drip:wl:pick",
  wlGun: "drip:wl:gun",
  wlSearch: "drip:wl:search",
  wlBack: "drip:wl:back",
  pvModal: "drip:pv:modal",
  followModal: "drip:follow:modal",
} as const;

export const PANEL_IDS = ID;

export interface PanelDeps {
  /** The shop, wishlist and linking side (the old /shop, /wishlist, /link, /unlink). */
  commands: CommandDeps;
  /** Recap settings; null while recaps are off on this bot. */
  recap: RecapActions | null;
  roster: () => Roster;
  standing: (userId: string) => Standing;
  /** Whether a member's Riot sign-in is known to have stopped working. */
  linkDead?: (userId: string) => boolean;
  riotNameOf: (userId: string) => string | null;
  /** Following a Riot ID (HenrikDev) is set up. */
  canFollow: boolean;
  /** A fresh private link to the wishlist web page (src/web.ts); absent when the page isn't served. */
  wishlistLink?: (userId: string) => string;
  help: () => HelpInfo;
  /** Posts in the channel, pinging nobody (the shared how-to). */
  announce: (content: string, embeds: APIEmbed[]) => Promise<void>;
  now?: () => number;
}

/** Everything the panel shows for one person. Pure data, for panelMessage. */
export interface PanelView {
  isOwner: boolean;
  linking: boolean;
  recaps: boolean;
  canFollow: boolean;
  account: { kind: Standing["kind"]; riotName: string | null; dead?: boolean };
  /** Their roster entry, if any. */
  recap: Pick<RosterEntry, "tier" | "enabled" | "trigger" | "riotName"> | null;
  /** Wishlist size; null without a shop of their own. */
  wishlist: number | null;
  shopChannelId: string;
  recapChannelId: string;
  now: number;
  /** A line about what just changed. */
  notice?: string;
}

type Row = ActionRowBuilder<MessageActionRowComponentBuilder>;
const row = (...components: MessageActionRowComponentBuilder[]): Row => new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(...components);
const button = (id: string, label: string, style = ButtonStyle.Secondary, disabled = false) => new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);

/** The wishlist's buttons with "Add a skin" swapped for a link to the search page. */
function withSearchLink(r: Row, url: string): Row {
  const ids = r.components.map((c) => (c.data as { custom_id?: string }).custom_id);
  if (!ids.includes(ID.wlAdd)) return r;
  const open = new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(url).setLabel(S().btnOpenSearch);
  return row(open, ...r.components.filter((_, n) => ids[n] !== ID.wlAdd));
}

/** The panel: who you are to the bot, and a button for everything you can do. */
export function panelMessage(v: PanelView): { content: string; embeds: APIEmbed[]; components: Row[]; flags: number; allowedMentions: { parse: [] } } {
  const hasShop = v.account.kind !== "none";
  const fields: NonNullable<APIEmbed["fields"]> = [];
  fields.push({
    name: S().riotAccount,
    value:
      v.account.kind === "owner"
        ? fill(S().ownerLine, { name: v.account.riotName ?? S().linkedFallback })
        : v.account.kind === "member"
          ? fill(v.account.dead ? S().deadLine : S().linkedLine, { name: v.account.riotName ?? S().linkedFallback })
          : v.linking
            ? S().notLinkedPanel
            : S().noLinking,
    inline: false,
  });
  if (hasShop) {
    fields.push({ name: S().dailyShop, value: fill(S().dailyShopValue, { channel: `<#${v.shopChannelId}>`, time: nextReset(v.now) }), inline: true });
    fields.push({ name: S().wishlistField, value: fill(S().wishlistValue, { n: v.wishlist ?? 0, max: MAX_ENTRIES }), inline: true });
  }
  if (v.recaps) {
    const r = v.recap;
    fields.push({
      name: S().recapsField,
      value: !r
        ? hasShop
          ? fill(S().recapsFriendsOnly, { channel: `<#${v.recapChannelId}>` })
          : v.canFollow
            ? fill(S().recapsNotFollowing, { channel: `<#${v.recapChannelId}>` })
            : S().recapsNeedLink
        : `${r.enabled ? S().onBold : `${S().offBold}${hasShop ? S().recapsOffEverywhere : ""}`}${r.tier === "followed" ? fill(S().followingName, { name: r.riotName ?? S().yourRiotId }) : ""} · ${r.trigger === "poll" ? S().checksPoll : S().checksPresence}`,
      inline: false,
    });
  }
  const embed: APIEmbed = {
    title: "daily-drip",
    color: 0xcba6f7,
    description: [v.notice ? `✓ ${v.notice}` : null, S().panelIntro].filter(Boolean).join("\n\n"),
    fields,
    footer: { text: S().panelFooter },
  };

  const rows: Row[] = [
    row(
      button(ID.shop, S().btnShop, ButtonStyle.Primary, !hasShop),
      button(ID.wishlist, S().btnWishlist, ButtonStyle.Secondary, !hasShop),
      button(ID.preview, S().btnPreview),
      button(ID.help, S().btnHelp),
      button(ID.legend, S().legend),
    ),
  ];
  const account: MessageActionRowComponentBuilder[] = [];
  if (v.linking && v.account.kind === "none") account.push(button(ID.link, S().btnLink, ButtonStyle.Success));
  if (v.recaps) {
    const r = v.recap;
    if (hasShop && !r) account.push(button(ID.recapOn, S().btnRecapsJoin), button(ID.recapOff, S().btnRecapsOut));
    else if (hasShop) account.push(r?.enabled ? button(ID.recapOff, S().btnRecapsOn, ButtonStyle.Success) : button(ID.recapOn, S().btnRecapsOff));
    else if (v.canFollow) account.push(r ? button(ID.leave, S().btnStopFollowing, ButtonStyle.Danger) : button(ID.follow, S().btnFollow));
    if (r) account.push(button(ID.trigger, r.trigger === "poll" ? S().btnTriggerPoll : S().btnTriggerPresence));
    account.push(button(ID.list, S().btnList));
  }
  // A member links again without unlinking first: it replaces a sign-in that stopped working.
  if (v.linking && v.account.kind === "member") account.push(button(ID.relink, S().btnRelink, v.account.dead ? ButtonStyle.Primary : ButtonStyle.Secondary), button(ID.unlink, S().btnUnlink, ButtonStyle.Danger));
  if (account.length) rows.push(row(...account.slice(0, 5)));
  // Anyone's shop from today's fetch, only for the person asking.
  rows.push(row(new UserSelectMenuBuilder().setCustomId(ID.peek).setPlaceholder(S().peekMenu)));
  if (v.isOwner && v.recaps) rows.push(row(new UserSelectMenuBuilder().setCustomId(ID.remove).setPlaceholder(S().removeMenu)));
  return { content: "", embeds: [embed], components: rows, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

/** Your wishlist: the list, a menu to remove entries, and buttons to add one or clear it. */
/** A typed name that matched several skins: pick one of them, or all of them (the typed text). */
export interface WishPick {
  text: string;
  skins: string[];
}

/** Value prefix of the "every skin with this in its name" choice. */
const PICK_ALL = "all:";

export function wishlistView(entries: string[], offers: Parameters<typeof listText>[1], notice?: string, pick?: WishPick): { content: string; components: Row[]; flags: number; allowedMentions: { parse: [] } } {
  const rows: Row[] = [];
  if (pick) {
    rows.push(
      row(
        new StringSelectMenuBuilder()
          .setCustomId(ID.wlPick)
          .setPlaceholder(S().wishPickMenu)
          .addOptions(
            { label: fill(S().wishPickAll, { text: pick.text, n: pick.skins.length }).slice(0, 100), value: `${PICK_ALL}${pick.text}`.slice(0, 100) },
            ...pick.skins.slice(0, 24).map((name) => ({ label: name.slice(0, 100), value: name.slice(0, 100) })),
          ),
      ),
    );
  }
  if (entries.length) {
    rows.push(
      row(
        new StringSelectMenuBuilder()
          .setCustomId(ID.wlRemove)
          .setPlaceholder(S().wlRemoveMenu)
          .setMinValues(1)
          .setMaxValues(Math.min(entries.length, 25))
          .addOptions(entries.slice(0, 25).map((e) => ({ label: e.slice(0, 100), value: e.slice(0, 100) }))),
      ),
    );
  }
  rows.push(row(button(ID.wlAdd, S().btnAddSkin, ButtonStyle.Primary, entries.length >= MAX_ENTRIES), button(ID.wlClear, S().btnClear, ButtonStyle.Danger, entries.length === 0)));
  return { content: [notice ? `✓ ${notice}` : null, listText(entries, offers)].filter(Boolean).join("\n\n"), components: rows, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
}

// ---------- the skin picker: a gun, then its skins, a page at a time ----------

/** A store skin with what the picker shows beside it. */
export interface BrowseSkin {
  name: string;
  weapon: string;
  line: string | null;
  rarity: string | null;
}

const PAGE = 25;
const SKIN_MENU = "drip:wl:skin|";
const PAGE_BUTTON = "drip:wl:pg|";

/** Every store skin with its line and rarity, from the catalog (the base level the shop sells). */
export function browseSkins(catalog: Catalog | null): BrowseSkin[] {
  const out = new Map<string, BrowseSkin>();
  for (const s of Object.values(catalog?.skins ?? {})) {
    if (s.level !== 1 || !s.tier || out.has(s.name)) continue;
    out.set(s.name, { name: s.name, weapon: s.weapon, line: s.collection, rarity: catalog?.tiers[s.tier]?.name ?? null });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The picker's rows: the gun menu; with a gun chosen, its skins (one page) and the page, search and close buttons. */
export function pickerRows(skins: BrowseSkin[], weapon: string | null, page: number): Row[] {
  const guns = [...new Set(skins.map((s) => s.weapon))].sort((a, b) => a.localeCompare(b)).slice(0, 25);
  const rows: Row[] = [
    row(
      new StringSelectMenuBuilder()
        .setCustomId(ID.wlGun)
        .setPlaceholder(weapon ?? S().wishGunMenu)
        .addOptions(guns.map((g) => ({ label: g, value: g, default: g === weapon }))),
    ),
  ];
  const nav: MessageActionRowComponentBuilder[] = [];
  if (weapon) {
    const list = skins.filter((s) => s.weapon === weapon);
    const pages = Math.max(1, Math.ceil(list.length / PAGE));
    const p = Math.min(Math.max(0, page), pages - 1);
    rows.push(
      row(
        new StringSelectMenuBuilder()
          .setCustomId(`${SKIN_MENU}${p}|${weapon}`.slice(0, 100))
          .setPlaceholder(fill(S().wishSkinMenu, { weapon, page: p + 1, pages }).slice(0, 150))
          .addOptions(
            list.slice(p * PAGE, p * PAGE + PAGE).map((s) => ({
              label: s.name.slice(0, 100),
              value: s.name.slice(0, 100),
              ...(s.line || s.rarity ? { description: [s.line, s.rarity].filter(Boolean).join(" · ").slice(0, 100) } : {}),
            })),
          ),
      ),
    );
    nav.push(button(`${PAGE_BUTTON}${p - 1}|${weapon}`.slice(0, 100), S().btnPrev, ButtonStyle.Secondary, p === 0));
    nav.push(button(`${PAGE_BUTTON}${p + 1}|${weapon}`.slice(0, 100), S().btnNext, ButtonStyle.Secondary, p >= pages - 1));
  }
  nav.push(button(ID.wlSearch, S().btnSearch), button(ID.wlBack, S().btnClose));
  rows.push(row(...nav));
  return rows;
}

function textModal(id: string, title: string, fields: { id: string; label: string; description: string; placeholder: string; required: boolean; max: number }[]): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(id)
    .setTitle(title)
    .addLabelComponents(
      ...fields.map((f) =>
        new LabelBuilder()
          .setLabel(f.label)
          .setDescription(f.description)
          .setTextInputComponent(new TextInputBuilder().setCustomId(f.id).setStyle(TextInputStyle.Short).setRequired(f.required).setMaxLength(f.max).setPlaceholder(f.placeholder)),
      ),
    );
}

/** A wishlist entry from what was typed: a store skin's exact name, or part of a name for every skin with it. */
export function wishlistEntry(typed: string, skins: { name: string }[]): { entry: string; matches: number } {
  const text = typed.trim();
  const exact = skins.find((s) => s.name.toLowerCase() === text.toLowerCase());
  if (exact) return { entry: exact.name, matches: 1 };
  return { entry: text, matches: skins.filter((s) => s.name.toLowerCase().includes(text.toLowerCase())).length };
}

export function createPanel(deps: PanelDeps) {
  const now = () => deps.now?.() ?? Date.now();

  function view(userId: string, notice?: string): PanelView {
    const standing = deps.standing(userId);
    const shop = shopFor(userId, deps.commands);
    const entry = deps.recap ? (deps.roster()[userId] ?? null) : null;
    const info = deps.help();
    return {
      isOwner: userId === deps.commands.ownerId,
      linking: Boolean(deps.commands.members),
      recaps: Boolean(deps.recap),
      canFollow: deps.canFollow,
      account: { kind: standing.kind, riotName: deps.riotNameOf(userId), dead: deps.linkDead?.(userId) ?? false },
      recap: entry ? { tier: entry.tier, enabled: entry.enabled, trigger: entry.trigger, riotName: entry.riotName } : null,
      wishlist: shop ? shop.getWishlist().length : null,
      shopChannelId: info.shopChannelId,
      recapChannelId: info.recapChannelId,
      now: now(),
      notice,
    };
  }

  function myWishlist(userId: string, notice?: string) {
    const shop = shopFor(userId, deps.commands);
    if (!shop) return null;
    return wishlistView(shop.getWishlist(), liveSnapshot(shop, deps.commands)?.offers ?? [], notice);
  }

  /** The wishlist view with its picture (skin lines by rarity), replacing any old picture. */
  async function withWishlistCard(userId: string, view: ReturnType<typeof wishlistView>) {
    const shop = shopFor(userId, deps.commands);
    const entries = shop?.getWishlist() ?? [];
    const today = shop ? (liveSnapshot(shop, deps.commands)?.offers ?? []).map((o) => o.name) : [];
    const png = entries.length ? await renderWishlistCard(entries, deps.commands.catalog?.() ?? null, today, MAX_ENTRIES).catch((err: unknown) => (log.warn("wishlist card failed", { error: err }), null)) : null;
    const { flags: _f, ...v } = view;
    // With the web page on, "Add a skin" opens it (live search) instead of the menu picker.
    const link = deps.wishlistLink?.(userId);
    const rest = link ? { ...v, components: v.components.map((r) => withSearchLink(r, link)) } : v;
    return png
      ? { ...rest, embeds: [{ color: 0xcba6f7, image: { url: "attachment://wishlist.png" } }], files: [{ attachment: Buffer.from(png), name: "wishlist.png" }], attachments: [] }
      : { ...rest, embeds: [], attachments: [] };
  }

  /** Redraw the panel the button was on, with a line about what changed. */
  async function redraw(i: Interaction & { update: (o: object) => Promise<unknown> }, notice: string): Promise<void> {
    const { flags: _flags, ...message } = panelMessage(view(i.user.id, notice));
    await i.update(message);
  }

  async function onInteraction(i: Interaction): Promise<void> {
    if (i.isChatInputCommand() && i.commandName === "drip") {
      await i.reply(panelMessage(view(i.user.id)));
      return;
    }

    if (i.isButton() && i.customId.startsWith(PAGE_BUTTON)) {
      const [page = "0", ...rest] = i.customId.slice(PAGE_BUTTON.length).split("|");
      await i.update({ components: pickerRows(browseSkins(deps.commands.catalog?.() ?? null), rest.join("|"), Number(page)) });
      return;
    }

    if (i.isButton() && i.customId.startsWith("drip:")) {
      const userId = i.user.id;
      switch (i.customId) {
        case ID.shop:
          await handleShopCommand(i, deps.commands);
          return;
        case ID.wishlist: {
          const v = myWishlist(userId);
          if (!v) return void (await i.reply({ content: refusal(deps.commands), flags: MessageFlags.Ephemeral }));
          // Drawing the picture takes a moment: acknowledge first.
          await i.deferReply({ flags: MessageFlags.Ephemeral });
          await i.editReply(await withWishlistCard(userId, v));
          return;
        }
        case ID.preview:
          await i.showModal(
            textModal(ID.pvModal, S().previewTitle, [
              { id: "skin", label: S().skinLabel, description: S().skinHint, placeholder: "Reaver Vandal", required: true, max: 100 },
              { id: "level", label: S().levelLabel, description: S().levelHint, placeholder: "4", required: false, max: 2 },
            ]),
          );
          return;
        case ID.help:
          await i.reply({ embeds: [helpEmbed(deps.help(), { isOwner: userId === deps.commands.ownerId, shared: false, now: now() })], components: [row(button(ID.helpShare, S().btnShareHelp))], flags: MessageFlags.Ephemeral });
          return;
        case ID.legend: {
          // The legend card: how to read the recap, blame and praise cards. Only for the person who asked.
          await i.deferReply({ flags: MessageFlags.Ephemeral });
          const png = await renderLegendCard().catch(() => null);
          await i.editReply(
            png
              ? { embeds: [{ color: 0xcba6f7, image: { url: "attachment://legend.png" } }], files: [{ attachment: Buffer.from(png), name: "legend.png" }] }
              : { content: S().legendFailed },
          );
          return;
        }
        case ID.helpShare:
          await deps.announce("", [helpEmbed(deps.help(), { isOwner: false, shared: true, now: now() })]);
          await i.update({ content: S().postedInChannel, embeds: [], components: [] });
          return;
        case ID.link:
        case ID.relink:
          await handleLinkCommand(i, deps.commands);
          return;
        case ID.unlink:
          await i.reply({
            content: S().unlinkConfirm,
            components: [row(button(ID.unlinkYes, S().btnUnlinkYes, ButtonStyle.Danger))],
            flags: MessageFlags.Ephemeral,
          });
          return;
        case ID.unlinkYes:
          await handleUnlinkCommand(i, deps.commands);
          // The way back in, right there: the open panel still shows the old buttons.
          if (!shopFor(userId, deps.commands) && deps.commands.members)
            await i.followUp({ content: S().unlinkedRelink, components: [row(button(ID.link, S().btnLink, ButtonStyle.Success))], flags: MessageFlags.Ephemeral });
          return;
        case ID.follow:
          await i.showModal(textModal(ID.followModal, S().followTitle, [{ id: "riot_id", label: S().riotIdLabel, description: S().riotIdHint, placeholder: "Name#TAG", required: true, max: 40 }]));
          return;
        case ID.wlAdd:
          // The picker replaces the buttons in place; the list and its picture stay above it.
          await i.update({ components: pickerRows(browseSkins(deps.commands.catalog?.() ?? null), null, 0) });
          return;
        case ID.wlSearch:
          await i.showModal(
            textModal(ID.wlModal, S().wishlistTitle, [
              { id: "skin", label: S().wishSkinLabel, description: S().wishSkinHint, placeholder: S().wishPlaceholder, required: true, max: 60 },
            ]),
          );
          return;
        case ID.wlBack: {
          const v = myWishlist(userId);
          await i.update({ components: v?.components ?? [] });
          return;
        }
        case ID.wlClear: {
          const shop = shopFor(userId, deps.commands);
          if (!shop) return void (await i.reply({ content: refusal(deps.commands), flags: MessageFlags.Ephemeral }));
          const n = shop.getWishlist().length;
          await shop.setWishlist([]);
          await i.deferUpdate();
          await i.editReply(await withWishlistCard(userId, wishlistView([], [], fill(S().cleared, { n, entries: n === 1 ? S().entryOne : S().entryMany }))));
          return;
        }
      }
      if (!deps.recap) return void (await i.reply({ content: S().recapsNotOn, flags: MessageFlags.Ephemeral }));
      const recap = deps.recap;
      switch (i.customId) {
        case ID.recapOn:
          await redraw(i, await recap.on(userId));
          return;
        case ID.recapOff:
          await redraw(i, await recap.off(userId));
          return;
        case ID.leave:
          await redraw(i, await recap.leave(userId));
          return;
        case ID.trigger: {
          const current = deps.roster()[userId]?.trigger ?? "presence";
          await redraw(i, await recap.trigger(userId, current === "poll" ? "presence" : "poll"));
          return;
        }
        case ID.list:
          await i.reply({ content: recap.list(), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
          return;
      }
      return;
    }

    if (i.isUserSelectMenu() && i.customId === ID.peek) {
      const target = i.values[0] ?? "";
      const who = `<@${target}>`;
      const shop = shopFor(target, deps.commands);
      const snapshot = shop ? liveSnapshot(shop, deps.commands) : null;
      if (!snapshot) {
        await i.reply({ content: fill(shop ? S().peekNoShop : S().peekNotLinked, { who }), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        return;
      }
      // From today's fetch only: looking never signs in with someone else's account.
      await i.reply({ ...shopMessage(snapshot, { userId: target, ping: false, riotName: deps.commands.riotName?.(target) ?? null }), flags: MessageFlags.Ephemeral });
      return;
    }

    if (i.isUserSelectMenu() && i.customId === ID.remove && deps.recap) {
      const target = i.values[0];
      await redraw(i, target ? await deps.recap.remove(i.user.id, target) : S().pickSomeone);
      return;
    }

    if (i.isStringSelectMenu()) {
      if (i.customId === ID.wlRemove) {
        const shop = shopFor(i.user.id, deps.commands);
        if (!shop) return void (await i.reply({ content: refusal(deps.commands), flags: MessageFlags.Ephemeral }));
        let entries = shop.getWishlist();
        for (const value of i.values) {
          const change = removeEntry(entries, value);
          if (change.ok) entries = change.entries;
        }
        await shop.setWishlist(entries);
        await i.deferUpdate();
        const v = wishlistView(entries, liveSnapshot(shop, deps.commands)?.offers ?? [], fill(S().removedEntries, { n: i.values.length, entries: i.values.length === 1 ? S().entryOne : S().entryMany }));
        await i.editReply(await withWishlistCard(i.user.id, v));
        return;
      }
      if (i.customId === ID.wlGun) {
        await i.update({ components: pickerRows(browseSkins(deps.commands.catalog?.() ?? null), i.values[0] ?? null, 0) });
        return;
      }
      // A pick after the add form matched several skins (one of them, or all of them), or from the picker.
      if (i.customId === ID.wlPick || i.customId.startsWith(SKIN_MENU)) {
        const shop = shopFor(i.user.id, deps.commands);
        if (!shop) return void (await i.reply({ content: refusal(deps.commands), flags: MessageFlags.Ephemeral }));
        const value = i.values[0] ?? "";
        const change = addEntry(shop.getWishlist(), value.startsWith(PICK_ALL) ? value.slice(PICK_ALL.length) : value);
        if (change.ok) await shop.setWishlist(change.entries);
        await i.deferUpdate();
        const notice = change.ok ? fill(S().addedEntry, { entry: change.entry, extra: "" }) : change.reason;
        await i.editReply(await withWishlistCard(i.user.id, wishlistView(shop.getWishlist(), liveSnapshot(shop, deps.commands)?.offers ?? [], notice)));
        return;
      }
      // The menus under a shop post.
      if (i.customId === SHOP_PREVIEW_MENU) {
        await previewSkin(i, deps.commands, i.values[0] ?? "", null);
        return;
      }
      if (i.customId === SHOP_WISH_MENU) {
        const shop = shopFor(i.user.id, deps.commands);
        if (!shop) return void (await i.reply({ content: refusal(deps.commands), flags: MessageFlags.Ephemeral }));
        const name = i.values[0] ?? "";
        const change = addEntry(shop.getWishlist(), name);
        if (change.ok) await shop.setWishlist(change.entries);
        await i.reply({ content: change.ok ? fill(S().addedFromShop, { entry: change.entry }) : change.reason, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        return;
      }
      return;
    }

    if (i.isModalSubmit()) await onModal(i);
  }

  async function onModal(i: ModalSubmitInteraction): Promise<void> {
    if (i.customId === ID.pvModal) {
      const levelText = i.fields.getTextInputValue("level").trim();
      const level = levelText ? Number(levelText) : null;
      await previewSkin(i as unknown as RepliableInteraction & Parameters<typeof previewSkin>[0], deps.commands, i.fields.getTextInputValue("skin"), Number.isInteger(level) ? level : null);
      return;
    }
    if (i.customId === ID.followModal) {
      if (!deps.recap) return void (await i.reply({ content: S().recapsNotOn, flags: MessageFlags.Ephemeral }));
      await deps.recap.startFollow(i, i.fields.getTextInputValue("riot_id"));
      return;
    }
    if (i.customId === ID.wlModal) {
      const shop = shopFor(i.user.id, deps.commands);
      if (!shop) return void (await i.reply({ content: refusal(deps.commands), flags: MessageFlags.Ephemeral }));
      const typed = i.fields.getTextInputValue("skin").trim();
      const offers = liveSnapshot(shop, deps.commands)?.offers ?? [];
      const skins = deps.commands.storeSkins();
      const { entry, matches } = wishlistEntry(typed, skins);
      let v: ReturnType<typeof wishlistView>;
      if (matches > 1) {
        // Several skins match what was typed: let them pick one, or all of them, instead of guessing.
        const names = skins.filter((s) => s.name.toLowerCase().includes(typed.toLowerCase())).map((s) => s.name).sort((a, b) => a.localeCompare(b));
        v = wishlistView(shop.getWishlist(), offers, fill(S().wishPickPrompt, { n: names.length, text: typed }), { text: typed, skins: names });
      } else {
        // One skin (its catalog name, even from a part), or none yet: add it.
        const exact = matches === 1 ? (skins.find((s) => s.name.toLowerCase().includes(typed.toLowerCase()))?.name ?? entry) : entry;
        const change = addEntry(shop.getWishlist(), exact);
        if (change.ok) await shop.setWishlist(change.entries);
        const notice = change.ok ? fill(S().addedEntry, { entry: change.entry, extra: matches === 0 ? S().noSkinYet : "" }) : change.reason;
        v = wishlistView(shop.getWishlist(), offers, notice);
      }
      if (i.isFromMessage()) await i.deferUpdate();
      else await i.deferReply({ flags: MessageFlags.Ephemeral });
      await i.editReply(await withWishlistCard(i.user.id, v));
    }
  }

  return { onInteraction, view };
}

export function listenForPanel(client: Client, deps: PanelDeps): void {
  const panel = createPanel(deps);
  // Tracked, so a shutdown waits for commands still being answered (src/inflight.ts).
  client.on(Events.InteractionCreate, (interaction) =>
    void track(async () => {
      try {
        await panel.onInteraction(interaction);
      } catch (err) {
        // Error messages only: never the interaction, which can hold a pasted sign-in address.
        log.error("panel interaction failed", { error: err });
      }
    }),
  );
}
