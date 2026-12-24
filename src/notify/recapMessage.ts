// The recap message (Match Recap Spec: Recap message). One embed per match:
//
//   @Tyler @friend1      the text pings every roster member who played, and only them
//   Victory 13–9 · Ascent · Competitive · 38 min            green; red on a loss, grey on a draw or split
//   @Tyler · Tyler  Jett  21/14/5  ACS 268  HS 24%  ADR 162  +21 RR → Gold 2 (45)
//   ...one line per tracked player, highest ACS first
//   Your team / Enemy team: a code block each, sorted by ACS, tracked players marked ▶
//
// Posted as soon as the stats are in, then edited once when a late RR change arrives; Discord doesn't
// notify on edits, so nobody is pinged twice. Roster members put themselves on the roster (Match
// Recap Spec: Roster & consent). Pure: the caller resolves names through the catalog.

import { ActionRowBuilder, type APIEmbed, ButtonBuilder, ButtonStyle, escapeMarkdown, type MessageActionRowComponentBuilder } from "discord.js";
import { fill, S } from "../strings.ts";
import type { CatalogNames } from "../catalog.ts";
import type { MatchRecap, RecapPlayer } from "../recap.ts";
import { teamByAcs, teamResult } from "../recap.ts";
import type { RrUpdate } from "../riot/matches.ts";
import type { DiscordMessage } from "./discord.ts";

/** A tracked player's RR: known, still on its way, or given up on (after 15 min, the spec drops it). */
export type RrState = RrUpdate | "pending" | "none";

export interface RecapInput {
  recap: MatchRecap;
  /** PUUIDs of the people shown: roster members in this match, and linked friends on their team. */
  tracked: string[];
  /** By PUUID; only competitive matches have RR. */
  rr: Record<string, RrState>;
  names: CatalogNames | null;
  /** Found by the daily sweep, not by a live poll. */
  late?: boolean;
  /** PUUID -> Discord user ID of each roster member: their mention, and who gets pinged. Friends without recaps on aren't in it. */
  discordIds?: Record<string, string>;
  /** Riot IDs the bot knows (by PUUID), for players whose name the match data leaves blank. */
  riotNames?: Record<string, string>;
  /** Silly peeks and bullets landed, for people with recaps on (src/notify/roundText.ts). */
  roundText?: string;
  /** Whether its rounds are kept, for the ▶ Replay button. */
  replay?: boolean;
  /** The coach's tip per tracked player (src/coach.ts), when there is one. */
  tips?: Record<string, string>;
}

export const COLOR = { win: 0x3ba55d, loss: 0xed4245, neutral: 0x99aab5 } as const;
const NAME_WIDTH = 12;
const AGENT_WIDTH = 9;

const QUEUES: Record<string, string> = {
  competitive: "Competitive",
  unrated: "Unrated",
  swiftplay: "Swiftplay",
  spikerush: "Spike Rush",
  premier: "Premier",
  deathmatch: "Deathmatch",
  ggteam: "Escalation",
  hurm: "Team Deathmatch",
  newmap: "New Map",
};

export function queueName(queue: string): string {
  return QUEUES[queue] ?? (queue ? queue.charAt(0).toUpperCase() + queue.slice(1) : "Custom");
}

export function recapMessage(input: RecapInput): DiscordMessage {
  const { recap, tracked, names } = input;
  const result = teamResult(recap, tracked);
  const map = recap.mapName ?? names?.maps[recap.mapId] ?? names?.maps[recap.mapId.toLowerCase()] ?? recap.mapId;
  const headline = !result
    ? S().match
    : result.kind === "split"
      ? `${S().split} ${result.score}`
      : `${result.kind === "victory" ? S().victory : result.kind === "defeat" ? S().defeat : S().draw} ${result.score}`;
  const color = result?.kind === "victory" ? COLOR.win : result?.kind === "defeat" ? COLOR.loss : COLOR.neutral;

  const agent = (p: RecapPlayer) => names?.agents[p.agentId] ?? (p.agentId ? p.agentId.slice(0, 8) : "?");
  const rank = (tier: number) => names?.ranks[String(tier)] ?? `tier ${tier}`;
  // Riot's match data can leave names blank; then the bot's own record, then the agent.
  const gameName = (p: RecapPlayer) => (p.riotName ?? input.riotNames?.[p.puuid] ?? agent(p)).split("#")[0] as string;

  // One line per tracked player, highest ACS first.
  const trackedPlayers = recap.players.filter((p) => tracked.includes(p.puuid)).sort((a, b) => (b.acs ?? -1) - (a.acs ?? -1));
  const lines = trackedPlayers.map((p) => {
    const discordId = input.discordIds?.[p.puuid];
    const who = discordId ? `<@${discordId}> · **${escapeMarkdown(gameName(p))}**` : `**${escapeMarkdown(gameName(p))}**`;
    const parts = [who, agent(p), kda(p)];
    if (p.acs !== null) parts.push(`ACS ${p.acs}`);
    if (p.hsPercent !== null) parts.push(`HS ${p.hsPercent}%`);
    if (p.adr !== null) parts.push(`ADR ${p.adr}`);
    const rr = input.rr[p.puuid];
    if (rr === "pending") parts.push("RR …");
    else if (rr && rr !== "none") parts.push(`${rr.earned >= 0 ? "+" : ""}${rr.earned} RR → ${rank(rr.tierAfter)} (${rr.after})`);
    return parts.join("  ");
  });

  // Teams: the tracked players' team first ("Your team"); a split keeps Riot's order.
  const teamIds = recap.teams.map((t) => t.teamId);
  const ourTeam = result && result.kind !== "split" ? result.teamId : null;
  const ordered = ourTeam ? [ourTeam, ...teamIds.filter((t) => t !== ourTeam)] : teamIds;
  const fields = ordered.slice(0, 2).map((teamId, i) => ({
    name: ourTeam ? (i === 0 ? S().yourTeam : S().enemyTeam) : fill(S().team, { id: teamId }),
    value: scoreboard(teamByAcs(recap, teamId), tracked, agent, gameName),
    inline: false,
  }));

  const coach = coachText(input);
  const embed: APIEmbed = {
    title: [headline, map, queueName(recap.queue), recap.lengthMinutes ? `${recap.lengthMinutes} ${S().minutes}` : ""].filter(Boolean).join(" · "),
    description: [lines.join("\n"), input.roundText, coach].filter(Boolean).join("\n\n") || undefined,
    color,
    fields,
    footer: { text: `${S().matchFooter} ${recap.matchId.slice(0, 8)}${input.late ? ` · ${S().late}` : ""}` },
    timestamp: recap.startedAt,
  };
  // Ping the tracked players who are mapped to a Discord user, and only them.
  const pinged = [...new Set(trackedPlayers.flatMap((p) => (input.discordIds?.[p.puuid] ? [input.discordIds[p.puuid] as string] : [])))];
  return { content: pinged.map((id) => `<@${id}>`).join(" "), embeds: [embed], allowedMentions: { users: pinged }, components: [recapButtons(recap.matchId, input.replay)] };
}

/** The buttons under a recap (src/verdictCommands.ts answers them); the match ID rides in the custom ID. */
export const RECAP_BUTTON = { praise: "rc:praise:", blame: "rc:blame:", coach: "rc:coach:", replay: "rc:replay:" } as const;
/** The legend card's button, under recaps and verdicts and in /drip (src/panel.ts answers it). */
export const LEGEND_BUTTON = "drip:legend";

export function recapButtons(matchId: string, replay = false): ActionRowBuilder<MessageActionRowComponentBuilder> {
  return new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(
    ...(replay ? [new ButtonBuilder().setCustomId(RECAP_BUTTON.replay + matchId).setLabel(S().replay).setStyle(ButtonStyle.Primary)] : []),
    new ButtonBuilder().setCustomId(RECAP_BUTTON.praise + matchId).setLabel(S().praise).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(RECAP_BUTTON.blame + matchId).setLabel(S().blame).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(RECAP_BUTTON.coach + matchId).setLabel(S().coachMe).setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(LEGEND_BUTTON).setLabel(S().legend).setStyle(ButtonStyle.Secondary),
  );
}

/** The coach's tips, one per tracked player who has one, highest ACS first; undefined without any. */
export function coachText(input: RecapInput): string | undefined {
  const tips = input.tips ?? {};
  const players = input.recap.players.filter((p) => input.tracked.includes(p.puuid) && tips[p.puuid]).sort((a, b) => (b.acs ?? -1) - (a.acs ?? -1));
  if (players.length === 0) return undefined;
  const name = (p: RecapPlayer) => (p.riotName ?? input.riotNames?.[p.puuid] ?? input.names?.agents[p.agentId] ?? "Player").split("#")[0] as string;
  const lines = players.map((p) => {
    const id = input.discordIds?.[p.puuid];
    return `${id ? `<@${id}> · ` : ""}**${escapeMarkdown(name(p))}** · ${escapeMarkdown(tips[p.puuid] as string)}`;
  });
  return [`**${S().coach}**`, ...lines, `-# ${S().coachNote}`].join("\n");
}

export const CARD_FILE = "recap.png";

/**
 * The recap with its card image: the same text (pings) and title, the coach's tips as the text,
 * the card as the embed's image, and the footer. Without a card, the text recap stays as it is.
 */
export function withCard(message: DiscordMessage, png: Uint8Array | null, input?: RecapInput): DiscordMessage {
  const embed = message.embeds[0];
  if (!png || !embed) return message;
  const words = [input?.roundText, input ? coachText(input) : undefined].filter(Boolean).join("\n\n");
  return {
    ...message,
    embeds: [{ title: embed.title, color: embed.color, ...(words ? { description: words.slice(0, 4096) } : {}), image: { url: `attachment://${CARD_FILE}` }, footer: embed.footer, timestamp: embed.timestamp }],
    files: [{ attachment: Buffer.from(png), name: CARD_FILE }],
  };
}

function kda(p: RecapPlayer): string {
  return p.kills === null ? "—" : `${p.kills}/${p.deaths}/${p.assists}`;
}

/** A code block: marker, agent, name, K/D/A, ACS. Names are cut to 12 and stripped of backticks. */
function scoreboard(players: RecapPlayer[], tracked: string[], agent: (p: RecapPlayer) => string, gameName: (p: RecapPlayer) => string): string {
  const rows = players.map((p) => {
    const marker = tracked.includes(p.puuid) ? "▶" : " ";
    const name = gameName(p).replaceAll("`", "'").slice(0, NAME_WIDTH).padEnd(NAME_WIDTH);
    return `${marker} ${agent(p).slice(0, AGENT_WIDTH).padEnd(AGENT_WIDTH)} ${name} ${kda(p).padEnd(8)} ${(p.acs === null ? "—" : String(p.acs)).padStart(3)}`;
  });
  return `\`\`\`\n${rows.join("\n") || " "}\n\`\`\``;
}
