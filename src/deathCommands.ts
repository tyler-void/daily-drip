// /deaths player: map: side: — the death map (src/notify/deathMap.ts), posted for everyone to see,
// pinging nobody. Only for people with recaps on, since only their rounds are kept (src/events.ts).

import { type Client, escapeMarkdown, Events, SlashCommandBuilder } from "discord.js";
import type { CatalogNames } from "./catalog.ts";
import type { EventStore, Side } from "./events.ts";
import { track } from "./inflight.ts";
import { log } from "./log.ts";
import { DEATHS_FILE, loadMinimap, minimapOf, renderDeathMap } from "./notify/deathMap.ts";
import { active, type Roster } from "./roster.ts";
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
export interface DeathInteraction {
  user: { id: string };
  options: { getString(name: string): string | null };
  deferReply(): Promise<unknown>;
  editReply(options: { content: string; files?: { attachment: Buffer; name: string; description?: string }[]; allowedMentions: { parse: [] } }): Promise<unknown>;
}

export function createDeathCommands(deps: DeathDeps) {
  const entryOf = (input: string | null, callerId: string) => {
    const id = input?.startsWith("user:") ? input.slice(5) : null;
    const on = active(deps.roster());
    if (!input) return on.find((e) => e.discordUserId === callerId) ?? null;
    const q = input.toLowerCase();
    return on.find((e) => e.discordUserId === id) ?? on.find((e) => e.riotName?.toLowerCase() === q || deps.userName(e.discordUserId)?.toLowerCase() === q) ?? null;
  };

  async function choices(focused: { name: string; value: string }, player: string | null, callerId: string): Promise<{ name: string; value: string }[]> {
    const q = focused.value.trim().toLowerCase();
    if (focused.name === "player") {
      return active(deps.roster())
        .map((e) => ({ name: [deps.userName(e.discordUserId), e.riotName ? `(${e.riotName})` : null].filter(Boolean).join(" ").slice(0, 100) || "?", value: `user:${e.discordUserId}` }))
        .filter((c) => c.name.toLowerCase().includes(q))
        .slice(0, 25);
    }
    // Maps they have deaths on, most matches first.
    const entry = entryOf(player, callerId);
    const count = new Map<string, number>();
    for (const m of entry ? await deps.events.of(entry.puuid) : []) count.set(m.map, (count.get(m.map) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1]).filter(([map]) => map.toLowerCase().includes(q)).slice(0, 25).map(([map, n]) => ({ name: `${map} (${n})`, value: map }));
  }

  async function command(i: DeathInteraction): Promise<void> {
    await i.deferReply();
    const say = (content: string) => i.editReply({ content, allowedMentions: { parse: [] } });
    const input = i.options.getString("player");
    const entry = entryOf(input, i.user.id);
    if (!entry) return void (await say(input ? S().deathsNotOnThem : S().deathsNotOn));
    const asked = i.options.getString("side");
    const side: Side | null = asked === "attack" || asked === "defence" ? asked : null;
    const wanted = (i.options.getString("map") ?? "").trim().toLowerCase();
    const matches = (await deps.events.of(entry.puuid)).filter((m) => m.map.toLowerCase() === wanted);
    const player = entry.riotName ?? deps.userName(entry.discordUserId) ?? "?";
    const deaths = matches.flatMap((m) => m.mine.deaths).filter((d) => d.side !== null && (!side || d.side === side));
    if (deaths.length === 0) return void (await say(fill(S().deathsNone, { who: escapeMarkdown(player.split("#")[0] as string) })));
    const first = matches[0] as (typeof matches)[number];
    const minimap = minimapOf(deps.names(), first.mapId);
    if (!minimap) return void (await say(S().deathsNoMap));
    const rounds = { attack: 0, defence: 0 };
    for (const r of matches.flatMap((m) => m.mine.rounds)) if (r.side) rounds[r.side]++;
    const png = await (deps.render ?? renderDeathMap)({ player, map: first.map, matches: matches.length, rounds, deaths, side, minimap, image: await (deps.image ?? loadMinimap)(minimap) });
    const silly = deaths.filter((d) => d.silly).length;
    const alt = `${fill(S().deathsTitle, { who: player.split("#")[0] as string, map: first.map })}. ${fill(S().deathsCount, { n: deaths.length, rounds: side ? rounds[side] : rounds.attack + rounds.defence })}, ${fill(S().deathsSilly, { n: silly })}.`;
    await i.editReply({ content: "", files: [{ attachment: Buffer.from(png), name: DEATHS_FILE, description: alt.slice(0, 1024) }], allowedMentions: { parse: [] } });
  }

  return { command, choices };
}

export function listenForDeathCommands(client: Client, handlers: ReturnType<typeof createDeathCommands>): void {
  client.on(Events.InteractionCreate, (i) =>
    void track(async () => {
      try {
        if (i.isAutocomplete() && i.commandName === "deaths") await i.respond(await handlers.choices(i.options.getFocused(true), i.options.getString("player"), i.user.id));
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
