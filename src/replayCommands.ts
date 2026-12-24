// ▶ Replay under a recap: posts the match as a short GIF (src/notify/replay.ts) for whoever pressed
// it, or for someone else in it with recaps on; buttons under it switch the same post to the others.
// Drawn from the rounds already kept (src/events.ts), so it asks no API for anything. Pings nobody.

import { ActionRowBuilder, type ButtonInteraction, ButtonBuilder, ButtonStyle, type Client, escapeMarkdown, Events, MessageFlags } from "discord.js";
import type { CatalogNames } from "./catalog.ts";
import type { EventStore, MatchEvents, PlayerEvents } from "./events.ts";
import { track } from "./inflight.ts";
import { log } from "./log.ts";
import { loadMinimap, minimapOf } from "./notify/deathMap.ts";
import { RECAP_BUTTON } from "./notify/recapMessage.ts";
import { countsOf, REPLAY_FILE, renderReplay } from "./notify/replay.ts";
import { active, type Roster, type RosterEntry } from "./roster.ts";
import { fill, S } from "./strings.ts";

/** Under a replay: show this person's instead. The match ID and a Discord user ID ride in the custom ID. */
export const REPLAY_BUTTON = "rp:";
/** Films kept ready, 0.1 to 0.3 MB each. */
const KEEP = 12;
/** Posts remembered, so a second press points at the first instead of posting again. */
const POSTS = 100;

export interface ReplayDeps {
  roster: () => Roster;
  events: EventStore;
  names: () => CatalogNames | null;
  /** Someone's Discord name, for the buttons. */
  userName: (userId: string) => string | null;
  render?: typeof renderReplay;
  image?: typeof loadMinimap;
}
type Reply = { content: string; files?: { attachment: Buffer; name: string; description: string }[]; attachments?: []; components?: ActionRowBuilder<ButtonBuilder>[]; allowedMentions: { parse: [] } };
export type ReplayInteraction = Pick<ButtonInteraction, "customId"> & {
  user: { id: string };
  deferReply(options?: { flags: MessageFlags.Ephemeral }): Promise<unknown>;
  deferUpdate(): Promise<unknown>;
  editReply(options: Reply): Promise<{ url: string } | unknown>;
};

export function createReplayCommands(deps: ReplayDeps) {
  const films = new Map<string, Promise<Uint8Array>>();
  const posts = new Map<string, string>();
  let drawing: Promise<unknown> = Promise.resolve();

  /** People in this match whose rounds are kept and who still have recaps on. */
  const peopleIn = (m: MatchEvents | null): RosterEntry[] => (m ? active(deps.roster()).filter((e) => m.players[e.puuid]?.results?.length) : []);
  const nameOf = (e: RosterEntry) => (e.riotName ?? deps.userName(e.discordUserId) ?? "?").split("#")[0] as string;

  function film(m: MatchEvents, puuid: string): Promise<Uint8Array> {
    const key = `${m.matchId}|${puuid}`;
    const kept = films.get(key);
    if (kept) return kept;
    const mine = m.players[puuid] as PlayerEvents;
    const minimap = minimapOf(deps.names(), m.mapId);
    // One at a time: each keeps a core busy for a second or two.
    const made = drawing.then(async () => (deps.render ?? renderReplay)({ map: m.map, agent: mine.agent, mine, minimap, image: minimap ? await (deps.image ?? loadMinimap)(minimap) : null }));
    drawing = made.catch(() => {});
    films.set(key, made);
    made.catch(() => films.delete(key));
    if (films.size > KEEP) films.delete(films.keys().next().value as string);
    return made;
  }

  async function show(m: MatchEvents, people: RosterEntry[], who: RosterEntry): Promise<Reply> {
    const mine = m.players[who.puuid] as PlayerEvents;
    const gif = await film(m, who.puuid);
    const end = countsOf(mine).at(-1) as ReturnType<typeof countsOf>[number];
    const row = new ActionRowBuilder<ButtonBuilder>().addComponents(
      people.slice(0, 5).map((e) => new ButtonBuilder().setCustomId(`${REPLAY_BUTTON}${m.matchId}:${e.discordUserId}`).setLabel(nameOf(e).slice(0, 80)).setStyle(e === who ? ButtonStyle.Primary : ButtonStyle.Secondary).setDisabled(e === who)),
    );
    const alt = `${nameOf(who)} · ${m.map} · ${mine.agent}: ${S().replayKills} ${end.kills}, ${S().replayDeaths} ${end.deaths}, ${S().replayScore} ${end.won}–${end.lost}.`;
    return {
      content: `▶ **${escapeMarkdown(nameOf(who))}** · ${m.map} · ${mine.agent}`,
      files: [{ attachment: Buffer.from(gif), name: REPLAY_FILE, description: alt.slice(0, 1024) }],
      attachments: [], // the film that was there before goes
      components: people.length > 1 ? [row] : [],
      allowedMentions: { parse: [] },
    };
  }

  const only = (content: string): Reply => ({ content, allowedMentions: { parse: [] } });

  /** ▶ Replay under a recap. */
  async function open(i: ReplayInteraction): Promise<void> {
    const matchId = i.customId.slice(RECAP_BUTTON.replay.length);
    const there = posts.get(matchId);
    const m = there !== undefined ? null : await deps.events.get(matchId);
    const people = peopleIn(m);
    const who = people.find((e) => e.discordUserId === i.user.id) ?? people[0];
    if (!m || !who) {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      await i.editReply(only(there ? fill(S().replayThere, { link: there }) : there === "" ? S().replayDrawing : S().replayNone));
      return;
    }
    posts.set(matchId, ""); // someone pressing while it's drawn doesn't start a second
    if (posts.size > POSTS) posts.delete(posts.keys().next().value as string);
    try {
      await i.deferReply();
      const sent = (await i.editReply(await show(m, people, who))) as { url?: string } | undefined;
      if (sent?.url) posts.set(matchId, sent.url);
      else posts.delete(matchId);
    } catch (err) {
      posts.delete(matchId);
      log.warn("a replay couldn't be posted", { error: err });
      await i.editReply(only(S().replayFailed));
    }
  }

  /** Someone else's, in the same post. */
  async function change(i: ReplayInteraction): Promise<void> {
    const [matchId = "", userId] = i.customId.slice(REPLAY_BUTTON.length).split(":");
    await i.deferUpdate();
    const m = await deps.events.get(matchId);
    const people = peopleIn(m);
    const who = people.find((e) => e.discordUserId === userId);
    if (!m || !who) return; // they switched recaps off since: the post stays as it is
    await i.editReply(await show(m, people, who));
  }

  return { open, change };
}

export function listenForReplays(client: Client, handlers: ReturnType<typeof createReplayCommands>): void {
  client.on(Events.InteractionCreate, (i) =>
    void track(async () => {
      if (!i.isButton()) return;
      try {
        if (i.customId.startsWith(RECAP_BUTTON.replay)) await handlers.open(i as unknown as ReplayInteraction);
        else if (i.customId.startsWith(REPLAY_BUTTON)) await handlers.change(i as unknown as ReplayInteraction);
      } catch (err) {
        log.error("replay button failed", { error: err });
      }
    }),
  );
}
