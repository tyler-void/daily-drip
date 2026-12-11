// The shop, linking and skin-preview handlers behind /drip's buttons (src/panel.ts), and the guild
// command registration (spec: Bot; Accounts). The shop answers from the cached snapshot while it has
// not expired; otherwise it runs under the run lock. It answers the owner, and linked members about
// their own account. Linking exists only when member linking is set up (TOKEN_KEY).

import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  type Client,
  Events,
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  type RESTPostAPIChatInputApplicationCommandsJSONBody,
  TextInputBuilder,
  TextInputStyle,
} from "discord.js";
import type { Result } from "./accounts.ts";
import { cookieDeadText } from "./alerts.ts";
import type { StoreSkin } from "./catalog.ts";
import type { HelpInfo } from "./help.ts";
import { track } from "./inflight.ts";
import { log, redact } from "./log.ts";
import { linkDeadText } from "./members.ts";
import { type DiscordMessage, previewMessage, shopMessage, skinCardMessage } from "./notify/discord.ts";
import { CookieDeadError } from "./riot/auth.ts";
import { LoginDeadError } from "./riot/login.ts";
import { findStoreSkin, type ShopSnapshot } from "./shop.ts";
import { DEFAULT_STRINGS, fill, S } from "./strings.ts";
import type { Catalog } from "./catalog.ts";
import { MAX_ENTRIES, matchWishlist } from "./wishlist.ts";

export const ANY_WEAPON = "any";
const NOT_OWNER = () => S().notOwner;
const NOT_LINKED = () => S().notLinked;
const LINKING_OFF = () => S().linkingOff;

export const LINK_PASTE_BUTTON = "link:paste";
export const LINK_MODAL = "link:modal";
export const LINK_ADDRESS_FIELD = "address";

/** Guild commands show up at once, unlike global ones. `set` replaces the whole list. */
export async function registerCommands(client: Client<true>, guildId: string, commands: { toJSON(): RESTPostAPIChatInputApplicationCommandsJSONBody }[]): Promise<void> {
  const guild = await client.guilds.fetch(guildId);
  await guild.commands.set(commands.map((c) => c.toJSON()));
}

/** What /shop and /wishlist use for one Discord user: the owner's account, or a member's. */
export interface UserShop {
  currentSnapshot(): ShopSnapshot | null;
  /** One run under the run lock. */
  runShop(): Promise<ShopSnapshot>;
  getWishlist(): string[];
  /** Saves under the run lock. */
  setWishlist(entries: string[]): Promise<void>;
}

/** Members' side of the commands. Absent when linking isn't set up. */
export interface MemberCommands {
  /** The member's shop, or null if this Discord user hasn't linked. */
  shopFor(userId: string): UserShop | null;
  /** May this user link? If so, a fresh sign-in link. */
  startLink(userId: string): Result<{ url: string }>;
  /** The pasted address -> a linked member. Under the run lock. */
  finishLink(user: { id: string; username: string }, pasted: string): Promise<Result<{ riotName: string | null }>>;
  /** Deletes the member's entry: sign-in token, shop and wishlist. Under the run lock. */
  unlink(userId: string): Promise<Result<unknown>>;
}

export interface CommandDeps {
  ownerId: string;
  /** False on a test bot (OWNER_SHOP=off): the owner has no shop of their own and links like a member. */
  ownerShop?: boolean;
  cookieFile: string;
  // The owner's account:
  currentSnapshot(): ShopSnapshot | null;
  /** One run under the run lock. */
  runShop(): Promise<ShopSnapshot>;
  getWishlist(): string[];
  /** Saves under the run lock. */
  setWishlist(entries: string[]): Promise<void>;
  /** Current store skins from the catalog, for autocomplete. */
  storeSkins(): StoreSkin[];
  /** What /help lists: the features this bot has switched on. */
  help?: () => HelpInfo;
  members?: MemberCommands;
  /** The current catalog, for /preview. */
  catalog?: () => Catalog | null;
  /** A Discord user's linked Riot ID, shown on their shop; null while unknown. */
  riotName?: (userId: string) => string | null;
  now?: () => number;
}

/** The owner's account, a linked member's, or null for anyone else. */
export function shopFor(userId: string, deps: CommandDeps): UserShop | null {
  if (userId === deps.ownerId && deps.ownerShop !== false) return deps;
  return deps.members?.shopFor(userId) ?? null;
}

export const refusal = (deps: CommandDeps) => (deps.members ? NOT_LINKED() : NOT_OWNER());

// ---------- /shop ----------

/** The parts of a slash-command interaction the handlers use, so tests can pass a fake. */
export interface CommandInteraction {
  user: { id: string };
  reply(options: Partial<DiscordMessage> & { flags?: number }): Promise<unknown>;
  deferReply(options?: { flags?: number }): Promise<unknown>;
  editReply(options: DiscordMessage): Promise<unknown>;
  /** A second message after the reply: the preview videos. */
  followUp?(options: DiscordMessage & { flags?: number }): Promise<unknown>;
}

/** The preview videos after a /shop reply, like after the daily post. Best-effort: the shop is already shown. */
export async function sendPreviews(interaction: CommandInteraction, snapshot: ShopSnapshot, label?: string, ephemeral = false): Promise<void> {
  const previews = previewMessage(snapshot, label);
  if (previews && interaction.followUp) {
    await interaction.followUp({ ...previews, ...(ephemeral ? { flags: MessageFlags.Ephemeral } : {}) }).catch((err: unknown) => log.warn("could not post the preview videos", { error: err }));
  }
}

export async function handleShopCommand(interaction: CommandInteraction, deps: CommandDeps): Promise<void> {
  const shop = shopFor(interaction.user.id, deps);
  if (!shop) {
    await interaction.reply({ content: refusal(deps), flags: MessageFlags.Ephemeral });
    return;
  }
  // Everyone's shop is public, like the daily post; the reply names whose it is, without a ping.
  const holder = { userId: interaction.user.id, ping: false, riotName: deps.riotName?.(interaction.user.id) ?? null };
  const cached = liveSnapshot(shop, deps);
  if (cached) {
    await interaction.reply(shopMessage(cached, holder));
    await sendPreviews(interaction, cached);
    return;
  }
  // A run takes a second or two; Discord wants an answer within 3 s, so defer first.
  await interaction.deferReply();
  try {
    const fresh = await shop.runShop();
    await interaction.editReply(shopMessage(fresh, holder));
    await sendPreviews(interaction, fresh);
  } catch (err) {
    const text =
      err instanceof CookieDeadError
        ? cookieDeadText(deps.cookieFile)
        : err instanceof LoginDeadError
          ? linkDeadText()
          : redact(fill(S().shopFailed, { error: err instanceof Error ? err.message : String(err) }));
    await interaction.editReply(plain(text));
  }
}

// ---------- wishlist ----------

export function listText(entries: string[], todaysOffers: ShopSnapshot["offers"]): string {
  if (entries.length === 0) return S().wishlistEmpty;
  const lines = entries.map((entry) => {
    const hits = matchWishlist(todaysOffers, [entry]);
    return hits.length > 0 ? `- ${entry}: ${fill(S().inTodaysShop, { names: hits.map((h) => h.name).join(", ") })}` : `- ${entry}`;
  });
  return `${fill(S().wishlistHeader, { n: entries.length, max: MAX_ENTRIES })}\n${lines.join("\n")}`;
}

// ---------- skin previews ----------

/**
 * Any store skin's card, then its preview video as a follow-up so Discord plays it inline, only for
 * the person who asked. Open to everyone: it reads only public catalog data, no account.
 */
export async function previewSkin(interaction: CommandInteraction, deps: CommandDeps, skinText: string, level: number | null): Promise<void> {
  const found = findStoreSkin(deps.catalog?.() ?? null, skinText, level);
  if (!found.ok) {
    await interaction.reply({ content: found.reason, flags: MessageFlags.Ephemeral });
    return;
  }
  const lv = found.level ? { level: found.level.level, label: found.level.label, of: found.levels } : undefined;
  await interaction.reply({ ...skinCardMessage(found.offer, lv), flags: MessageFlags.Ephemeral });
  const label = lv ? `level ${lv.level}: ${lv.label}` : undefined;
  await sendPreviews(interaction, { fetchedAt: "", expiresAt: "", hash: "", offers: [found.offer] }, label, true);
}

// ---------- /link and /unlink ----------

/** The linking steps (English by default; the owner's lines file can replace them). */
export const LINK_STEPS = DEFAULT_STRINGS.linkSteps;

export interface ReplyInteraction {
  user: { id: string; username: string };
  reply(options: { content: string; components?: ActionRowBuilder<ButtonBuilder>[]; flags?: number }): Promise<unknown>;
}

export async function handleLinkCommand(interaction: ReplyInteraction, deps: CommandDeps): Promise<void> {
  if (!deps.members) {
    await interaction.reply({ content: LINKING_OFF(), flags: MessageFlags.Ephemeral });
    return;
  }
  const start = deps.members.startLink(interaction.user.id);
  if (!start.ok) {
    log.info("a link was refused before Riot", { member: interaction.user.username, reason: start.reason });
    await interaction.reply({ content: start.reason, flags: MessageFlags.Ephemeral });
    return;
  }
  const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder().setStyle(ButtonStyle.Link).setURL(start.value.url).setLabel(S().btnSignIn),
    new ButtonBuilder().setStyle(ButtonStyle.Primary).setCustomId(LINK_PASTE_BUTTON).setLabel(S().btnPaste),
  );
  await interaction.reply({ content: S().linkSteps, components: [row], flags: MessageFlags.Ephemeral });
}

/** The form for the pasted address. Discord allows up to 4,000 characters; the address is far shorter. */
export function pasteModal(): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(LINK_MODAL)
    .setTitle(S().linkTitle)
    .addLabelComponents(
      new LabelBuilder()
        .setLabel(S().addressLabel)
        .setDescription(S().addressHint)
        .setTextInputComponent(
          new TextInputBuilder()
            .setCustomId(LINK_ADDRESS_FIELD)
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setMaxLength(4000)
            .setPlaceholder("http://localhost/redirect?...&code=..."),
        ),
    );
}

export interface PasteButtonInteraction {
  showModal(modal: ModalBuilder): Promise<unknown>;
  reply(options: { content: string; flags?: number }): Promise<unknown>;
}

export async function handlePasteButton(interaction: PasteButtonInteraction, deps: CommandDeps): Promise<void> {
  if (!deps.members) {
    await interaction.reply({ content: LINKING_OFF(), flags: MessageFlags.Ephemeral });
    return;
  }
  await interaction.showModal(pasteModal());
}

export interface LinkModalInteraction {
  user: { id: string; username: string };
  fields: { getTextInputValue(customId: string): string };
  deferReply(options?: { flags?: number }): Promise<unknown>;
  editReply(options: DiscordMessage): Promise<unknown>;
}

export async function handleLinkModal(interaction: LinkModalInteraction, deps: CommandDeps): Promise<void> {
  // Linking signs in to Riot, which takes longer than Discord's 3 s.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  if (!deps.members) {
    await interaction.editReply(plain(LINKING_OFF()));
    return;
  }
  let text: string;
  try {
    // The pasted address holds a one-time code: it goes to completeLink and nowhere else.
    const pasted = interaction.fields.getTextInputValue(LINK_ADDRESS_FIELD);
    const result = await deps.members.finishLink({ id: interaction.user.id, username: interaction.user.username }, pasted);
    text = result.ok
      ? fill(S().linkedDone, { as: result.value.riotName ? fill(S().linkedAs, { name: result.value.riotName }) : "" })
      : result.reason;
    // Refusals are logged (never the pasted address), so a friend who "can't link" can be helped.
    if (!result.ok) log.info("a link was refused", { member: interaction.user.username, reason: result.reason });
  } catch (err) {
    log.warn("a link failed", { member: interaction.user.username, error: err });
    text = redact(fill(S().linkFailed, { error: err instanceof Error ? err.message : String(err) }));
  }
  await interaction.editReply(plain(text));
}

export interface UnlinkInteraction {
  user: { id: string };
  deferReply(options?: { flags?: number }): Promise<unknown>;
  editReply(options: DiscordMessage): Promise<unknown>;
  reply(options: { content: string; flags?: number }): Promise<unknown>;
}

export const UNLINKED = DEFAULT_STRINGS.unlinked;

export async function handleUnlinkCommand(interaction: UnlinkInteraction, deps: CommandDeps): Promise<void> {
  if (!deps.members) {
    await interaction.reply({ content: LINKING_OFF(), flags: MessageFlags.Ephemeral });
    return;
  }
  // Deferred: deleting waits for the run lock.
  await interaction.deferReply({ flags: MessageFlags.Ephemeral });
  const result = await deps.members.unlink(interaction.user.id);
  await interaction.editReply(plain(result.ok ? S().unlinked : result.reason));
}

// ---------- wiring ----------
export function listenForCommands(client: Client, deps: CommandDeps): void {
  // Tracked, so a shutdown waits for commands still being answered (src/inflight.ts).
  client.on(Events.InteractionCreate, (interaction) =>
    void track(async () => {
    try {
      if (interaction.isButton()) {
        if (interaction.customId === LINK_PASTE_BUTTON) await handlePasteButton(interaction, deps);
        return;
      }
      if (interaction.isModalSubmit()) {
        if (interaction.customId === LINK_MODAL) await handleLinkModal(interaction, deps);
        return;
      }
    } catch (err) {
      // Error messages only: never the interaction, which can hold a pasted sign-in address.
      log.error("command failed", { error: err });
    }
    }),
  );
}

export function liveSnapshot(shop: UserShop, deps: CommandDeps): ShopSnapshot | null {
  const snapshot = shop.currentSnapshot();
  return snapshot && Date.parse(snapshot.expiresAt) > (deps.now?.() ?? Date.now()) ? snapshot : null;
}

function plain(content: string): DiscordMessage {
  return { content, embeds: [], allowedMentions: { parse: [] } };
}
