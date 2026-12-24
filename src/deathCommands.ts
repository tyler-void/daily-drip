// /deaths player: map: side: — the death map (src/notify/deathMap.ts), posted for everyone to see,
// pinging nobody, with buttons for the side and a menu for the map that redraw the same post. Only for people with recaps on, since only their rounds are kept (src/events.ts).

import { ActionRowBuilder, ButtonBuilder, ButtonStyle, type Client, escapeMarkdown, Events, type MessageActionRowComponentBuilder, SlashCommandBuilder, StringSelectMenuBuilder } from "discord.js";
import type { CatalogNames } from "./catalog.ts";
import { type EventStore, placeNear, repeatedSpot, type Side } from "./events.ts";
import { track } from "./inflight.ts";
import { log } from "./log.ts";
import { DEATHS_FILE, loadMinimap, minimapOf, renderDeathMap } from "./notify/deathMap.ts";
import { active, type Roster, type RosterEntry } from "./roster.ts";
import { fill, S } from "./strings.ts";

export const deathsCommand = new SlashCommandBuilder()
  .setName("deaths")
  .setDescription("Where someone keeps dying on a map, and which of those were silly peeks")
  .addStringOption((o) => o.setName("map").setDescription("Which map").setRequired(true).setAutocomplete(true).setMaxLength(40))
  .addStringOption((o) => o.setName("player").setDescription("Someone with recaps on; empty = you").setAutocomplete(true).setMaxLength(100))
  .addStringOption((o) => o.setName("side").setDescription("Only one side; empty = both").addChoices({ name: "attack", value: "attack" }, { name: "defence", value: "defence" }));

export interface DeathDeps {
  roster: () => Roster;
  events: EventStore;
  names: () => CatalogNames | null;
  /** Someone's Discord name, for the player list. */
  userName: (userId: string) => string | null;
  render?: typeof renderDeathMap;
  image?: typeof loadMinimap;
}
interface Reply {
  content: string;
  files?: { attachment: Buffer; name: string; description?: string }[];
  attachments?: [];
  components?: ActionRowBuilder<MessageActionRowComponentBuilder>[];
  allowedMentions: { parse: [] };
}
export interface DeathInteraction {
  user: { id: string };
  options: { getString(name: string): string | null };
  deferReply(): Promise<unknown>;
  editReply(options: Reply): Promise<unknown>;
}
/** A side button or the map menu under a posted map. */
export interface DeathChange {
  customId: string;
  values?: string[];
  deferUpdate(): Promise<unknown>;
  editReply(options: Reply): Promise<unknown>;
}

/** What to show rides in the custom ID: the person's Discord ID, the side (or "both"), the map. */
export const DEATHS_SIDE = "dm:side:";
export const DEATHS_MAP = "dm:map:";
const sideOf = (s: string | null | undefined): Side | null => (s === "attack" || s === "defence" ? s : null);

export function createDeathCommands(deps: DeathDeps) {
  const entryOf = (input: string | null, callerId: string) => {
    const id = input?.startsWith("user:") ? input.slice(5) : null;
    const on = active(deps.roster());
    if (!input) return on.find((e) => e.discordUserId === callerId) ?? null;
    const q = input.toLowerCase();
    return on.find((e) => e.discordUserId === id) ?? on.find((e) => e.riotName?.toLowerCase() === q || deps.userName(e.discordUserId)?.toLowerCase() === q) ?? null;
  };

  /** Maps they've played, most matches first. */
  async function mapsOf(entry: RosterEntry): Promise<[string, number][]> {
    const count = new Map<string, number>();
    for (const m of await deps.events.of(entry.puuid)) count.set(m.map, (count.get(m.map) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1]);
  }

  async function choices(focused: { name: string; value: string }, player: string | null, callerId: string): Promise<{ name: string; value: string }[]> {
    const q = focused.value.trim().toLowerCase();
    if (focused.name === "player") {
      return active(deps.roster())
        .map((e) => ({ name: [deps.userName(e.discordUserId), e.riotName ? `(${e.riotName})` : null].filter(Boolean).join(" ").slice(0, 100) || "?", value: `user:${e.discordUserId}` }))
        .filter((c) => c.name.toLowerCase().includes(q))
        .slice(0, 25);
    }
    const entry = entryOf(player, callerId);
    return (entry ? await mapsOf(entry) : []).filter(([map]) => map.toLowerCase().includes(q)).slice(0, 25).map(([map, n]) => ({ name: `${map} (${n})`, value: map }));
  }

  async function command(i: DeathInteraction): Promise<void> {
    await i.deferReply();
    const input = i.options.getString("player");
    const entry = entryOf(input, i.user.id);
    await i.editReply(entry ? await show(entry, i.options.getString("map") ?? "", sideOf(i.options.getString("side"))) : only(input ? S().deathsNotOnThem : S().deathsNotOn));
  }

  /** A button or the menu under a map: the same post, redrawn. Someone who switched recaps off since isn't drawn again. */
  async function change(i: DeathChange): Promise<void> {
    await i.deferUpdate();
    const [, kind, userId, side, ...map] = i.customId.split(":");
    const entry = active(deps.roster()).find((e) => e.discordUserId === userId);
    if (!entry) return;
    await i.editReply(await show(entry, kind === "map" ? (i.values?.[0] ?? "") : map.join(":"), sideOf(side)));
  }

  const only = (content: string): Reply => ({ content, allowedMentions: { parse: [] } });

  async function show(entry: RosterEntry, map: string, side: Side | null): Promise<Reply> {
    const wanted = map.trim().toLowerCase();
    const matches = (await deps.events.of(entry.puuid)).filter((m) => m.map.toLowerCase() === wanted);
    const player = entry.riotName ?? deps.userName(entry.discordUserId) ?? "?";
    const deaths = matches.flatMap((m) => m.mine.deaths).filter((d) => d.side !== null && (!side || d.side === side));
    const first = matches[0];
    const controls = first ? { attachments: [] as [], components: await controlsFor(entry, first.map, side) } : {}; // a post being redrawn loses its old picture
    if (deaths.length === 0 || !first) return { ...only(fill(S().deathsNone, { who: escapeMarkdown(player.split("#")[0] as string) })), ...controls };
    const minimap = minimapOf(deps.names(), first.mapId);
    if (!minimap) return { ...only(S().deathsNoMap), ...controls };
    const rounds = { attack: 0, defence: 0 };
    for (const r of matches.flatMap((m) => m.mine.rounds)) if (r.side) rounds[r.side]++;
    const png = await (deps.render ?? renderDeathMap)({ player, map: first.map, matches: matches.length, rounds, deaths, side, minimap, image: await (deps.image ?? loadMinimap)(minimap) });
    const silly = deaths.filter((d) => d.silly).length;
    const alt = `${fill(S().deathsTitle, { who: player.split("#")[0] as string, map: first.map })}. ${fill(S().deathsCount, { n: deaths.length, rounds: side ? rounds[side] : rounds.attack + rounds.defence })}, ${fill(S().deathsSilly, { n: silly })}.`;
    // The circled spots by name, as text: readable on a phone too.
    const near = (["attack", "defence"] as const).flatMap((s) => {
      const on = deaths.filter((d) => d.side === s);
      const spot = repeatedSpot(on);
      const place = spot && placeNear(minimap.places, spot.at);
      return spot && place ? [fill(S().deathsNear, { side: s === "attack" ? S().sideAttack : S().sideDefence, n: spot.count, deaths: on.length, place: escapeMarkdown(place) })] : [];
    });
    return { content: near.join("\n"), files: [{ attachment: Buffer.from(png), name: DEATHS_FILE, description: alt.slice(0, 1024) }], allowedMentions: { parse: [] }, ...controls };
  }

  async function controlsFor(entry: RosterEntry, map: string, side: Side | null): Promise<ActionRowBuilder<MessageActionRowComponentBuilder>[]> {
    const button = (value: Side | "both", label: string) => {
      const chosen = value === (side ?? "both");
      return new ButtonBuilder().setCustomId(`${DEATHS_SIDE}${entry.discordUserId}:${value}:${map}`.slice(0, 100)).setLabel(label).setStyle(chosen ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(chosen);
    };
    const rows = [new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(button("both", S().sideBoth), button("attack", S().sideAttack), button("defence", S().sideDefence))];
    const others = (await mapsOf(entry)).filter(([m]) => m !== map).slice(0, 25);
    if (others.length) {
      const menu = new StringSelectMenuBuilder().setCustomId(`${DEATHS_MAP}${entry.discordUserId}:${side ?? "both"}`).setPlaceholder(S().deathsMapMenu).addOptions(others.map(([m, n]) => ({ label: `${m} (${n})`.slice(0, 100), value: m.slice(0, 100) })));
      rows.push(new ActionRowBuilder<MessageActionRowComponentBuilder>().addComponents(menu));
    }
    return rows;
  }

  return { command, change, choices };
}

export function listenForDeathCommands(client: Client, handlers: ReturnType<typeof createDeathCommands>): void {
  client.on(Events.InteractionCreate, (i) =>
    void track(async () => {
      try {
        if (i.isAutocomplete() && i.commandName === "deaths") await i.respond(await handlers.choices(i.options.getFocused(true), i.options.getString("player"), i.user.id));
        else if ((i.isButton() && i.customId.startsWith(DEATHS_SIDE)) || (i.isStringSelectMenu() && i.customId.startsWith(DEATHS_MAP))) await handlers.change(i as unknown as DeathChange);
        else if (i.isChatInputCommand() && i.commandName === "deaths") {
          await handlers.command(i as unknown as DeathInteraction).catch(async (err: unknown) => {
            log.warn("/deaths failed", { error: err });
            await i.editReply({ content: S().deathsFailed, allowedMentions: { parse: [] } });
          });
        }
      } catch (err) {
        log.error("deaths command failed", { error: err });
      }
    }),
  );
}
