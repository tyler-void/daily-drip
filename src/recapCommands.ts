// /recap player: match: (a recap of anyone's recent match, on demand), and the recap actions the
// /drip panel offers (Match Recap Spec: Roster & consent): turn recaps on or off, follow a Riot ID
// (after a private explanation and a Confirm button) or stop following it, the trigger, the list,
// and the owner's remove. Everyone on the roster put themselves there; the owner can remove people
// but never add them. A follow is announced in the channel.

import { ActionRowBuilder, type APIEmbed, ButtonBuilder, ButtonStyle, type Client, escapeMarkdown, Events, type MessageActionRowComponentBuilder, MessageFlags, SlashCommandBuilder } from "discord.js";
import type { CatalogNames } from "./catalog.ts";
import type { Henrik, HenrikAccount } from "./henrik.ts";
import { track } from "./inflight.ts";
import { log, redact } from "./log.ts";
import { LoginDeadError } from "./riot/login.ts";
import { type RecapInput, recapMessage, withCard } from "./notify/recapMessage.ts";
import type { MatchPicker } from "./matchPicker.ts";
import { findMatch, type LookupDeps, MAX_MATCH_NUMBER, parseMatchPick, type Person, playerChoices, resolvePlayer } from "./recapLookup.ts";
import * as roster from "./roster.ts";
import { DEFAULT_STRINGS, fill, S } from "./strings.ts";

export const JOIN_YES = "recap:join:yes";
export const JOIN_NO = "recap:join:no";
const PENDING_MS = 5 * 60_000;

export const recapCommand = new SlashCommandBuilder()
  .setName("recap")
  .setDescription("A recap card of a recent match: yours, or anyone's")
  .addStringOption((o) => o.setName("player").setDescription("Someone on the bot, a Discord username, or a Riot ID (Name#TAG); empty = you").setAutocomplete(true).setMaxLength(100))
  .addStringOption((o) => o.setName("match").setDescription(`Pick from their recent matches, or 1 = latest, 2 = the one before, up to ${MAX_MATCH_NUMBER}`).setAutocomplete(true).setMaxLength(40));

/** What autocomplete needs from an interaction (a subset of discord.js's). */
export interface AutocompleteLike {
  user: { id: string };
  options: { getFocused(full: true): { name: string; value: string | number }; getString(name: string): string | null };
  respond(choices: { name: string; value: string }[]): Promise<unknown>;
}

/** Choices for a `player` or `match` option, shared by /recap show, /praise and /blame. */
export async function showChoices(a: AutocompleteLike, people: () => Person[], picker: MatchPicker | undefined): Promise<{ name: string; value: string }[]> {
  const focused = a.options.getFocused(true);
  if (focused.name === "player") return playerChoices(people(), String(focused.value));
  if (focused.name === "match" && picker) return picker.choices(a.user.id, a.options.getString("player"), String(focused.value));
  return [];
}

export interface RecapCommandDeps {
  ownerId: string;
  roster: () => roster.Roster;
  /** Saves under the run lock. */
  save: () => Promise<void>;
  /** The owner or a linked member (with their PUUID), or nobody. */
  standing: (userId: string) => roster.Standing;
  riotNameOf: (userId: string) => string | null;
  /** Null without HENRIK_API_KEY: /recap join is off. */
  henrik: Henrik | null;
  /** A short note in the recap channel; pings nobody. */
  announce: (text: string) => Promise<void>;
  /** Everyone the bot knows (linked and followed), for /recap show. */
  people: () => Person[];
  /** How /recap show fetches matches; null while recaps can't fetch anything. */
  lookup: LookupDeps;
  /** The `match` option's list of recent matches. */
  matchPicker?: MatchPicker;
  names: () => CatalogNames | null;
  /** Draws the recap card; null or a failure means the text recap. */
  card?: (input: RecapInput) => Promise<Uint8Array | null>;
  /** The coach's tips by PUUID; {} or a failure means none. */
  tips?: (input: RecapInput) => Promise<Record<string, string>>;
  now?: () => number;
}

export const JOIN_EXPLAINER = DEFAULT_STRINGS.followExplainer;

type Reply = { content: string; flags?: number; components?: (ActionRowBuilder<ButtonBuilder> | ActionRowBuilder<MessageActionRowComponentBuilder>)[]; embeds?: APIEmbed[]; allowedMentions?: { parse: [] } | { users: string[] }; files?: { attachment: Buffer; name: string }[] };

/** An interaction the actions can answer: a slash command, a button, or a form. */
export interface Answerable {
  user: { id: string; username: string };
  reply(options: Reply): Promise<unknown>;
  deferReply(options?: { flags?: number }): Promise<unknown>;
  editReply(options: Reply): Promise<unknown>;
}

export interface RecapInteraction extends Answerable {
  options: { getString(name: string): string | null };
}

export interface JoinButtonInteraction {
  user: { id: string; username: string };
  customId: string;
  update(options: Reply): Promise<unknown>;
  reply(options: Reply): Promise<unknown>;
}

export function createRecapCommands(deps: RecapCommandDeps) {
  const now = () => deps.now?.() ?? Date.now();
  /** User ID -> the account they asked to follow, until they confirm. */
  const pending = new Map<string, { account: HenrikAccount; at: number }>();
  const priv = (content: string): Reply => ({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
  const nameOf = (e: roster.RosterEntry) => e.riotName ?? e.puuid.slice(0, 8);

  /** Turn recaps on for a linked person (the owner or a member). Returns what to tell them. */
  async function on(userId: string): Promise<string> {
    const result = roster.turnOn(deps.roster(), userId, deps.standing(userId), deps.riotNameOf(userId), new Date(now()));
    if (result.ok) await deps.save();
    return result.ok ? S().recapsOnDone : result.reason;
  }

  async function off(userId: string): Promise<string> {
    const result = roster.turnOff(deps.roster(), userId, deps.standing(userId), deps.riotNameOf(userId), new Date(now()));
    if (result.ok) await deps.save();
    return result.ok ? S().recapsOffDone : result.reason;
  }

  /** A followed person stops following their Riot ID; the entry is deleted. */
  async function leave(userId: string): Promise<string> {
    const result = roster.leave(deps.roster(), userId, deps.standing(userId), new Date(now()));
    if (result.ok) await deps.save();
    return !result.ok ? result.reason : deps.roster()[userId] ? S().recapsOffDone : S().leaveDone;
  }

  async function trigger(userId: string, mode: "presence" | "poll"): Promise<string> {
    const result = roster.setTrigger(deps.roster(), userId, mode);
    if (result.ok) await deps.save();
    return result.ok ? (mode === "poll" ? S().triggerPollDone : S().triggerPresenceDone) : result.reason;
  }

  /** Who gets recaps. People who are off aren't named: some only ever asked to be left out. */
  function list(): string {
    const entries = roster.active(deps.roster()).sort((a, b) => a.addedAt.localeCompare(b.addedAt));
    const lines = entries.map((e) => `- <@${e.discordUserId}> ${escapeMarkdown(nameOf(e))} · ${e.tier}${e.trigger === "poll" ? " · polled" : ""}`);
    return lines.length ? `${fill(S().listHeader, { n: lines.length })}\n${lines.join("\n")}` : S().listEmpty;
  }

  /** Owner only: remove someone's recaps. */
  async function remove(callerId: string, targetId: string): Promise<string> {
    if (callerId !== deps.ownerId) return S().removeOwnerOnly;
    const result = roster.remove(deps.roster(), targetId, deps.standing(targetId), deps.riotNameOf(targetId), new Date(now()));
    if (result.ok) await deps.save();
    return result.ok ? (result.value.deleted ? S().removeDeleted : S().removeOff) : result.reason;
  }

  /** Someone who isn't linked asks to follow their Riot ID: the explanation and a Confirm button, privately. */
  async function startFollow(i: Answerable, riotId: string): Promise<void> {
    const id = i.user.id;
    if (!deps.henrik) {
      await i.reply(priv(S().followOff));
      return;
    }
    if (deps.standing(id).kind !== "none") {
      await i.reply(priv(S().followLinked));
      return;
    }
    await i.deferReply({ flags: MessageFlags.Ephemeral });
    let account: HenrikAccount | null;
    try {
      account = await deps.henrik.account(riotId);
    } catch (err) {
      await i.editReply(priv(redact(fill(S().followLookupFailed, { error: err instanceof Error ? err.message : String(err) }))));
      return;
    }
    if (!account) {
      await i.editReply(priv(S().followNoAccount));
      return;
    }
    pending.set(id, { account, at: now() });
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      new ButtonBuilder().setCustomId(JOIN_YES).setStyle(ButtonStyle.Success).setLabel(fill(S().followYes, { name: `${account.name}#${account.tag}` }).slice(0, 80)),
      new ButtonBuilder().setCustomId(JOIN_NO).setStyle(ButtonStyle.Secondary).setLabel(S().btnCancel),
    );
    await i.editReply({ ...priv(S().followExplainer), components: [row] });
  }

  /** /recap player: match: a recap card of anyone's recent match, public, pinging nobody. */
  async function show(i: Answerable, playerInput: string | null, matchInput: string | null): Promise<void> {
    const id = i.user.id;
    // Public; fetching takes longer than Discord's 3 s.
    await i.deferReply();
    const pick = parseMatchPick(matchInput);
    try {
      if (!pick.ok) {
        await i.editReply({ content: pick.reason, allowedMentions: { parse: [] } });
        return;
      }
      const people = deps.people();
      const target = await resolvePlayer(playerInput, id, people, deps.henrik);
      if (!target.ok) {
        await i.editReply({ content: target.reason, allowedMentions: { parse: [] } });
        return;
      }
      const found = await findMatch(target.value, pick.value, deps.lookup);
      if (!found.ok) {
        await i.editReply({ content: found.reason, allowedMentions: { parse: [] } });
        return;
      }
      const { recap, puuid, rr } = found.value;
      // The asked-for player, plus everyone else the bot knows (linked or followed) who was in that match.
      const tracked = [...new Set([puuid, ...recap.players.filter((p) => people.some((x) => x.puuid === p.puuid)).map((p) => p.puuid)])];
      const discordIds = Object.fromEntries(people.filter((p) => recap.players.some((x) => x.puuid === p.puuid)).map((p) => [p.puuid, p.discordUserId]));
      const riotNames = Object.fromEntries(people.filter((p) => p.riotName && recap.players.some((x) => x.puuid === p.puuid)).map((p) => [p.puuid, p.riotName as string]));
      const input = { recap, tracked, rr, names: deps.names(), discordIds, riotNames };
      const [png, tips] = await Promise.all([deps.card ? deps.card(input).catch(() => null) : null, deps.tips ? deps.tips(input).catch(() => ({})) : {}]);
      const withTips = { ...input, tips };
      const message = withCard(recapMessage(withTips), png, withTips);
      const who = target.value.kind === "person" ? (target.value.person.riotName ?? target.value.person.discordUsername ?? "their") : `${target.value.account.name}#${target.value.account.tag}`;
      const name = escapeMarkdown(who);
      const which =
        "matchId" in pick.value ? fill(S().matchById, { who: name, id: pick.value.matchId.slice(0, 8) }) : pick.value.n === 1 ? fill(S().latestMatch, { who: name }) : fill(S().matchBack, { who: name, n: pick.value.n });
      // On demand: mentions show names but ping nobody.
      await i.editReply({ ...message, content: `**${S().recap}** · ${which}`, allowedMentions: { parse: [] } });
    } catch (err) {
      log.warn("/recap failed", { error: err });
      const content =
        err instanceof LoginDeadError
          ? S().signInDead
          : redact(fill(S().fetchMatchFailed, { error: err instanceof Error ? err.message : String(err) }));
      await i.editReply({ content, allowedMentions: { parse: [] } });
    }
  }

  /** /recap: the recap card. */
  async function command(i: RecapInteraction): Promise<void> {
    await show(i, i.options.getString("player"), i.options.getString("match"));
  }

  async function button(b: JoinButtonInteraction): Promise<void> {
    const waiting = pending.get(b.user.id);
    pending.delete(b.user.id);
    if (b.customId === JOIN_NO) {
      await b.update({ ...priv(S().followCancelled), components: [] });
      return;
    }
    if (!waiting || now() - waiting.at > PENDING_MS) {
      await b.update({ ...priv(S().followExpired), components: [] });
      return;
    }
    const { account } = waiting;
    const riotName = `${account.name}#${account.tag}`;
    const result = roster.join(deps.roster(), b.user.id, deps.standing(b.user.id), { puuid: account.puuid, riotName, region: account.region }, new Date(now()));
    if (!result.ok) {
      await b.update({ ...priv(result.reason), components: [] });
      return;
    }
    await deps.save();
    await b.update({ ...priv(fill(S().followDone, { name: escapeMarkdown(riotName) })), components: [] });
    await deps.announce(fill(S().followAnnounce, { who: `<@${b.user.id}>`, name: escapeMarkdown(riotName) })).catch((err: unknown) => log.warn("could not announce a recap join", { error: err }));
    log.info("a server member joined recaps", { member: b.user.username });
  }

  /** Autocomplete for /recap show: the player (people the bot knows, a typed Riot ID) and their recent matches. */
  async function autocomplete(a: AutocompleteLike): Promise<void> {
    await a.respond(await showChoices(a, deps.people, deps.matchPicker));
  }

  return { command, button, autocomplete, on, off, leave, trigger, list, remove, startFollow, show };
}

export type RecapActions = ReturnType<typeof createRecapCommands>;

export function listenForRecapCommands(client: Client, handlers: ReturnType<typeof createRecapCommands>): void {
  // Tracked, so a shutdown waits for commands still being answered (src/inflight.ts).
  client.on(Events.InteractionCreate, (interaction) =>
    void track(async () => {
    try {
      if (interaction.isAutocomplete() && interaction.commandName === "recap") await handlers.autocomplete(interaction);
      else if (interaction.isChatInputCommand() && interaction.commandName === "recap") await handlers.command(interaction);
      else if (interaction.isButton() && (interaction.customId === JOIN_YES || interaction.customId === JOIN_NO)) await handlers.button(interaction);
    } catch (err) {
      log.error("recap command failed", { error: err });
    }
    }),
  );
}
