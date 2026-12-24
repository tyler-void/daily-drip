// /praise and /blame, and the verdict message the automatic one shares (src/verdict.ts); the
// buttons under recaps (👑 Praise, 💀 Blame, 🧠 Coach me) and under verdicts (🎲 Another line,
// ⚖️ Appeal).
// The player: the caller, or anyone (as /recap show). The match: their latest, `match` back, or one
// picked from their recent matches. The squad: the people the bot knows who are in the caller's
// voice channel; if the caller isn't in one, everyone the bot knows.

import {
  ActionRowBuilder,
  type ButtonInteraction,
  ButtonBuilder,
  ButtonStyle,
  type ChatInputCommandInteraction,
  type Client,
  escapeMarkdown,
  Events,
  type MessageActionRowComponentBuilder,
  MessageFlags,
  SlashCommandBuilder,
  type SlashCommandStringOption,
  StringSelectMenuBuilder,
  type StringSelectMenuInteraction,
} from "discord.js";
import type { CatalogNames } from "./catalog.ts";
import { coachText, LEGEND_BUTTON, RECAP_BUTTON, type RecapInput } from "./notify/recapMessage.ts";
import { track } from "./inflight.ts";
import { missingJob } from "./kits.ts";
import { log, redact } from "./log.ts";
import type { DiscordMessage } from "./notify/discord.ts";
import type { RecapPlayer } from "./recap.ts";
import type { MatchPicker } from "./matchPicker.ts";
import { showChoices } from "./recapCommands.ts";
import { S } from "./strings.ts";
import { findMatch, type LookupDeps, MAX_MATCH_NUMBER, type MatchPick, matchToJudge, parseMatchPick, type Person, recentMatches, resolvePlayer, type Target } from "./recapLookup.ts";
import { type AppealCase, type Captions, type Judgement, judge, pickVerdict, PLACE_NAME, type Verdict, type VerdictMode } from "./verdict.ts";

const playerOption = (o: SlashCommandStringOption) =>
  o.setName("player").setDescription("Who to judge: someone on the bot, a Discord username or a Riot ID; empty = the whole squad").setAutocomplete(true).setMaxLength(100);
const matchOption = (o: SlashCommandStringOption) =>
  o.setName("match").setDescription(`Pick from their recent matches, or 1 = latest, up to ${MAX_MATCH_NUMBER}`).setAutocomplete(true).setMaxLength(40);
export const praiseCommand = new SlashCommandBuilder().setName("praise").setDescription("Praise someone for your latest match together, or crown your squad's MVP").addStringOption(playerOption).addStringOption(matchOption);
export const blameCommand = new SlashCommandBuilder().setName("blame").setDescription("Blame someone for your latest match together, or roast your squad's bottom frag").addStringOption(playerOption).addStringOption(matchOption);

export const VERDICT_FILE = "verdict.png";

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** A job nobody on the team could do, in the bot's words. */
const GAP_TEXT = { block: "gapBlock", find: "gapFind", open: "gapOpen", stop: "gapStop", alone: "gapAlone", alive: "gapAlive" } as const;

/**
 * The verdict post: who's MVP and bottom frag with their line, pinging them when the bot knows
 * their Discord account, and the card as the image.
 */
export function verdictMessage(v: Verdict, captions: Captions, png: Uint8Array | null, discordIds: Record<string, string>, nameOf: (p: RecapPlayer) => string, names: CatalogNames | null = null): DiscordMessage {
  const gap = missingJob(v.recap.players.filter((p) => p.teamId === v.teamId).map((p) => names?.agents[p.agentId]));
  const who = (p: RecapPlayer) => (discordIds[p.puuid] ? `<@${discordIds[p.puuid]}> (**${escapeMarkdown(nameOf(p))}**)` : `**${escapeMarkdown(nameOf(p))}**`);
  const lines = [
    v.best ? `👑 **MVP** · ${who(v.best)}${captions.best ? `\n> ${escapeMarkdown(captions.best)}` : ""}` : null,
    v.worst ? `💀 **${capital(PLACE_NAME[v.metric].bottom)}** · ${who(v.worst)}${captions.worst ? `\n> ${escapeMarkdown(captions.worst)}` : ""}` : null,
    gap ? `-# ${S()[GAP_TEXT[gap]]}` : null,
  ].filter(Boolean);
  const pinged = [...new Set([v.best, v.worst].flatMap((p) => (p && discordIds[p.puuid] ? [discordIds[p.puuid] as string] : [])))];
  return {
    content: lines.join("\n"),
    embeds: png ? [{ color: v.worst && !v.best ? 0xf38ba8 : 0xfab387, image: { url: `attachment://${VERDICT_FILE}` } }] : [],
    allowedMentions: { users: pinged },
    ...(png ? { files: [{ attachment: Buffer.from(png), name: VERDICT_FILE }] } : {}),
  };
}

/** The same mentions, pinging only these users; the others are still named. */
export function onlyPing(mentions: DiscordMessage["allowedMentions"], userIds: string[]): DiscordMessage["allowedMentions"] {
  return { ...mentions, users: (mentions.users ?? []).filter((id) => userIds.includes(id)) };
}

export interface VerdictCommandDeps {
  people(): Person[];
  lookup: LookupDeps;
  /** Discord user IDs in the same voice channel as this user (them included), or null if they're not in one. */
  voiceMates(userId: string): string[] | null;
  /** Captions, card and message for a verdict; `variant` > 0 for another line. */
  build(v: Verdict, variant?: number): Promise<DiscordMessage>;
  /** Line, card and message for one player's judgement; `variant` > 0 for another line. */
  buildJudgement(j: Judgement, variant?: number): Promise<DiscordMessage>;
  /** The appeal's line. */
  appeal(c: AppealCase, variant?: number): Promise<string>;
  matchPicker?: MatchPicker;
  names(): CatalogNames | null;
  /** The coach's tips, for 🧠 Coach me. */
  tips?: (input: RecapInput) => Promise<Record<string, string>>;
}

// ---------- the buttons under a verdict ----------

/** A verdict post before it's built: the squad's, or one player's, and the line on top. */
export type VerdictPost = ({ kind: "verdict"; v: Verdict } | { kind: "judgement"; j: Judgement }) & { header: string };
type VerdictContext = VerdictPost & { variant: number; /** The line(s) last posted, for the appeal. */ line?: string };
const contexts = new Map<string, VerdictContext>();
export const VERDICT_BUTTON = { again: "jd:again:", appeal: "jd:appeal:" } as const;

/** Keep a posted verdict for its buttons (the newest 300, in memory); returns its key. */
export function keepVerdict(ctx: VerdictContext): string {
  const key = Math.random().toString(36).slice(2, 12);
  contexts.set(key, ctx);
  if (contexts.size > 300) contexts.delete(contexts.keys().next().value as string);
  return key;
}

/** The message with 🎲 Another line and ⚖️ Appeal under it, and the header line on top. */
export function withVerdictButtons(message: DiscordMessage, key: string, header: string): DiscordMessage {
  return {
    ...message,
    content: header ? `-# ${header}\n${message.content}` : message.content,
    components: [
      new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
        new ButtonBuilder().setCustomId(VERDICT_BUTTON.again + key).setLabel(S().anotherLine).setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(VERDICT_BUTTON.appeal + key).setLabel(S().appeal).setStyle(ButtonStyle.Secondary),
        new ButtonBuilder().setCustomId(LEGEND_BUTTON).setLabel(S().legend).setStyle(ButtonStyle.Secondary),
      ),
    ],
  };
}

/** Build, keep and add the buttons: what every verdict post goes through. */
export async function postable(ctx: VerdictPost, deps: Pick<VerdictCommandDeps, "build" | "buildJudgement">): Promise<DiscordMessage> {
  const full: VerdictContext = { ...ctx, variant: 0 };
  const message = full.kind === "verdict" ? await deps.build(full.v) : await deps.buildJudgement(full.j);
  full.line = quotedLines(message.content);
  return withVerdictButtons(message, keepVerdict(full), full.header);
}

/** The quoted lines of a verdict post (the "> " lines), for the appeal's context. */
export function quotedLines(content: string): string | undefined {
  const quoted = content.split("\n").filter((l) => l.startsWith("> ")).map((l) => l.slice(2).replace(/\\(.)/g, "$1"));
  return quoted.length ? quoted.join(" / ") : undefined;
}

const EXPIRED = "This one is too old for buttons (the bot has restarted since). Run `/blame` or `/praise` again.";

async function onVerdictButton(b: ButtonInteraction, deps: VerdictCommandDeps): Promise<void> {
  const again = b.customId.startsWith(VERDICT_BUTTON.again);
  const key = b.customId.slice((again ? VERDICT_BUTTON.again : VERDICT_BUTTON.appeal).length);
  const ctx = contexts.get(key);
  if (!ctx) return void (await b.reply({ content: EXPIRED, flags: MessageFlags.Ephemeral }));
  if (again) {
    // Redraw the post with a new line; the card is drawn again, so its old attachment goes.
    await b.deferUpdate();
    ctx.variant += 1;
    const message = ctx.kind === "verdict" ? await deps.build(ctx.v, ctx.variant) : await deps.buildJudgement(ctx.j, ctx.variant);
    ctx.line = quotedLines(message.content);
    const { replyTo: _r, ...edit } = withVerdictButtons(message, key, ctx.header);
    await b.editReply({ ...edit, attachments: [] } as never);
    return;
  }
  const c: AppealCase | null =
    ctx.kind === "judgement"
      ? { mode: ctx.j.mode, recap: ctx.j.recap, player: ctx.j.target, verdict: ctx.line }
      : ctx.v.worst
        ? { mode: "blame", recap: ctx.v.recap, player: ctx.v.worst, verdict: ctx.line }
        : ctx.v.best
          ? { mode: "praise", recap: ctx.v.recap, player: ctx.v.best, verdict: ctx.line }
          : null;
  if (!c) return void (await b.reply({ content: "Nothing to appeal.", flags: MessageFlags.Ephemeral }));
  await b.deferReply();
  await b.editReply({ content: await deps.appeal(c, ctx.variant), allowedMentions: { parse: [] } });
}

// ---------- the buttons under a recap ----------

const WHO_MENU = "rc:who:";

async function onRecapButton(b: ButtonInteraction, deps: VerdictCommandDeps): Promise<void> {
  const [, action, matchId = ""] = b.customId.split(":");
  const people = deps.people();
  if (action === "coach") {
    await b.deferReply({ flags: MessageFlags.Ephemeral });
    const recap = await matchToJudge(matchId, people, deps.lookup);
    if (!recap || !deps.tips) return void (await b.editReply({ content: recap ? "The coach isn't set up on this bot." : "Couldn't load that match." }));
    const me = people.find((p) => p.discordUserId === b.user.id);
    const mine = me && recap.players.some((p) => p.puuid === me.puuid) ? [me.puuid] : null;
    const tracked = mine ?? recap.players.filter((p) => people.some((x) => x.puuid === p.puuid)).map((p) => p.puuid);
    const input: RecapInput = { recap, tracked, rr: {}, names: deps.names() };
    const text = coachText({ ...input, tips: await deps.tips(input).catch(() => ({})) });
    await b.editReply({ content: text ? `${mine ? "" : "-# You weren't in this match; here's the coach for the people the bot knows.\n"}${text}` : "The coach couldn't answer right now (Gemini is busy). Try again in a minute.", allowedMentions: { parse: [] } });
    return;
  }
  const mode = action === "praise" ? "praise" : "blame";
  await b.deferReply({ flags: MessageFlags.Ephemeral });
  const recap = await matchToJudge(matchId, people, deps.lookup);
  if (!recap) return void (await b.editReply({ content: "Couldn't load that match." }));
  const names = deps.names();
  const known = (p: { puuid: string }) => people.some((x) => x.puuid === p.puuid);
  const players = [...recap.players].sort((a, b2) => Number(known(b2)) - Number(known(a)) || (b2.acs ?? -1) - (a.acs ?? -1));
  const menu = new StringSelectMenuBuilder()
    .setCustomId(`${WHO_MENU}${mode}:${matchId}`)
    .setPlaceholder(mode === "praise" ? "Who do you praise?" : "Who do you blame?")
    .addOptions(
      { label: mode === "praise" ? "👑 The squad's MVP" : "💀 The squad's bottom frag", value: "squad", description: "Among the people the bot knows in this match" },
      ...players.slice(0, 24).map((p) => ({
        label: `${(p.riotName ?? names?.agents[p.agentId] ?? "Player").split("#")[0]}`.slice(0, 100),
        value: p.puuid,
        description: `${names?.agents[p.agentId] ?? "Agent"} · ${p.kills ?? "?"}/${p.deaths ?? "?"}/${p.assists ?? "?"} · ${p.acs ?? "?"} ACS${known(p) ? " · on the bot" : ""}`.slice(0, 100),
      })),
    );
  await b.editReply({ content: mode === "praise" ? "Who gets the praise? The post goes in the channel." : "Who gets the blame? The post goes in the channel.", components: [new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu)] });
}

async function onWhoMenu(m: StringSelectMenuInteraction, deps: VerdictCommandDeps): Promise<void> {
  const [, , modeText, matchId = ""] = m.customId.split(":");
  const mode = modeText === "praise" ? "praise" : "blame";
  const choice = m.values[0] ?? "squad";
  await m.deferReply();
  const people = deps.people();
  const recap = await matchToJudge(matchId, people, deps.lookup);
  if (!recap) return void (await m.editReply({ content: "Couldn't load that match." }));
  const header = `Match ${matchId.slice(0, 8)} · ${mode === "praise" ? "praise" : "blame"} from <@${m.user.id}>`;
  if (choice === "squad") {
    const v = pickVerdict(recap, people.map((p) => p.puuid), mode);
    if (!v) return void (await m.editReply({ content: "Nobody to judge in that match." }));
    await m.editReply(await postable({ kind: "verdict", v, header }, deps));
    return;
  }
  const j = judge(recap, choice, mode);
  if (!j) return void (await m.editReply({ content: "They weren't in that match." }));
  await m.editReply(await postable({ kind: "judgement", j, header }, deps));
}

export async function handleVerdictCommand(i: ChatInputCommandInteraction, mode: VerdictMode, deps: VerdictCommandDeps): Promise<void> {
  await i.deferReply();
  const pick = parseMatchPick(i.options.getString("match"));
  try {
    if (!pick.ok) {
      await i.editReply({ content: pick.reason, allowedMentions: { parse: [] } });
      return;
    }
    const people = deps.people();
    const playerInput = i.options.getString("player");
    const target = await resolvePlayer(playerInput, i.user.id, people, deps.lookup.henrik);
    if (!target.ok) {
      await i.editReply({ content: target.reason, allowedMentions: { parse: [] } });
      return;
    }
    // A named player is judged on their own, in the newest match they played with the caller.
    if (playerInput?.trim() && (mode === "praise" || mode === "blame")) {
      await judgePlayer(i, mode, target.value, i.options.getString("match") ? pick.value : null, people, deps);
      return;
    }
    const found = await findMatch(target.value, pick.value, deps.lookup);
    if (!found.ok) {
      await i.editReply({ content: found.reason, allowedMentions: { parse: [] } });
      return;
    }
    const voice = deps.voiceMates(i.user.id);
    const squad = people.filter((p) => !voice || voice.includes(p.discordUserId)).map((p) => p.puuid);
    const v = pickVerdict(found.value.recap, squad, mode, found.value.puuid);
    if (!v) {
      await i.editReply({ content: "Nobody to judge in that match.", allowedMentions: { parse: [] } });
      return;
    }
    const scope = v.pool === "squad" ? (voice ? "the squad in your voice channel" : "the squad") : "your whole team (fewer than two of the squad played)";
    const which = "matchId" in pick.value ? `Match ${pick.value.matchId.slice(0, 8)}` : pick.value.n === 1 ? "Latest match" : `Match ${pick.value.n} back`;
    await i.editReply(await postable({ kind: "verdict", v, header: `${which}, judged among ${scope}` }, deps));
  } catch (err) {
    log.warn(`/${mode} failed`, { error: err });
    await i.editReply({ content: redact(`Couldn't judge that match: ${err instanceof Error ? err.message : String(err)}`), allowedMentions: { parse: [] } });
  }
}

/** The newest match in both players' recent histories (10 each), newest first by the caller's list. */
export async function matchTogether(caller: Target, target: Target, deps: LookupDeps): Promise<string | null> {
  const [mine, theirs] = await Promise.all([recentMatches(caller, MAX_MATCH_NUMBER, deps), recentMatches(target, MAX_MATCH_NUMBER, deps)]);
  const ids = new Set(theirs.map((m) => m.matchId.toLowerCase()));
  const found = mine.find((m) => ids.has(m.matchId.toLowerCase()))?.matchId ?? null;
  if (!found) log.info("no match played together", { callerMatches: mine.length, targetMatches: theirs.length, callerNewest: mine[0]?.matchId.slice(0, 8), targetNewest: theirs[0]?.matchId.slice(0, 8) });
  return found;
}

/** /blame player, /praise player: where they placed in a match, and a line for it. */
async function judgePlayer(i: ChatInputCommandInteraction, mode: "praise" | "blame", target: Target, pick: MatchPick | null, people: Person[], deps: VerdictCommandDeps): Promise<void> {
  const targetPuuid = target.kind === "person" ? target.person.puuid : target.account.puuid;
  const me = people.find((p) => p.discordUserId === i.user.id);
  let chosen = pick;
  let together = false;
  if (!chosen) {
    if (me && me.puuid !== targetPuuid) {
      const id = await matchTogether({ kind: "person", person: me }, target, deps.lookup);
      // Not found together: their own latest match, said so in the reply.
      chosen = id ? { matchId: id } : { n: 1 };
      together = Boolean(id);
    } else {
      chosen = { n: 1 };
    }
  }
  const found = await findMatch(target, chosen, deps.lookup);
  if (!found.ok) {
    await i.editReply({ content: found.reason, allowedMentions: { parse: [] } });
    return;
  }
  const j = judge(found.value.recap, targetPuuid, mode);
  if (!j) {
    await i.editReply({ content: "They weren't in that match.", allowedMentions: { parse: [] } });
    return;
  }
  const which = together
    ? "Your latest match together"
    : "matchId" in chosen
      ? `Match ${chosen.matchId.slice(0, 8)}`
      : chosen.n === 1
        ? pick
          ? "Their latest match"
          : "Their latest match (none of your last 10 matches was with them)"
        : `Match ${chosen.n} back`;
  await i.editReply(await postable({ kind: "judgement", j, header: which }, deps));
}

export const JUDGEMENT_FILE = "judgement.png";

/** The judgement post: the verdict in a line, pinging the judged player when the bot knows them, and the card. */
export function judgementMessage(j: Judgement, line: string, png: Uint8Array | null, discordIds: Record<string, string>, nameOf: (p: RecapPlayer) => string): DiscordMessage {
  const id = discordIds[j.target.puuid];
  const who = id ? `<@${id}> (**${escapeMarkdown(nameOf(j.target))}**)` : `**${escapeMarkdown(nameOf(j.target))}**`;
  const icon = { top: "👑", mid: "😐", bottom: "💀" }[j.standing];
  const head = `${icon} **${j.mode === "blame" ? "Blame" : "Praise"}** · ${who} · ${PLACE_NAME[j.metric][j.standing]} (#${j.place} of ${j.ranked.length})`;
  return {
    content: `${head}\n> ${escapeMarkdown(line)}`,
    embeds: png ? [{ color: j.standing === "top" ? 0xfab387 : j.standing === "bottom" ? 0xf38ba8 : 0xcba6f7, image: { url: `attachment://${JUDGEMENT_FILE}` } }] : [],
    allowedMentions: { users: id ? [id] : [] },
    ...(png ? { files: [{ attachment: Buffer.from(png), name: JUDGEMENT_FILE }] } : {}),
  };
}

export function listenForVerdictCommands(client: Client, deps: VerdictCommandDeps): void {
  // Tracked, so a shutdown waits for commands still being answered (src/inflight.ts).
  client.on(Events.InteractionCreate, (interaction) =>
    void track(async () => {
      if (interaction.isAutocomplete() && (interaction.commandName === "praise" || interaction.commandName === "blame")) {
        await interaction.respond(await showChoices(interaction, deps.people, deps.matchPicker)).catch(() => {});
        return;
      }
      try {
        if (interaction.isButton()) {
          const id = interaction.customId;
          if (id.startsWith(VERDICT_BUTTON.again) || id.startsWith(VERDICT_BUTTON.appeal)) await onVerdictButton(interaction, deps);
          else if (id.startsWith(RECAP_BUTTON.praise) || id.startsWith(RECAP_BUTTON.blame) || id.startsWith(RECAP_BUTTON.coach)) await onRecapButton(interaction, deps);
          return;
        }
        if (interaction.isStringSelectMenu() && interaction.customId.startsWith(WHO_MENU)) {
          await onWhoMenu(interaction, deps);
          return;
        }
        if (!interaction.isChatInputCommand()) return;
        if (interaction.commandName === "praise") await handleVerdictCommand(interaction, "praise", deps);
        else if (interaction.commandName === "blame") await handleVerdictCommand(interaction, "blame", deps);
      } catch (err) {
        log.error("verdict interaction failed", { error: err });
      }
    }),
  );
}
