// Entry point: the Discord bot plus the schedulers.
// Runs once at start, then after every shop reset; answers /drip, /recap, /deaths, /blame and /praise, and
// the buttons under its posts, in between. With TOKEN_KEY set, members can link their own Riot
// account (spec: Accounts).
// With RECAP=on, match recaps are posted after games (Match Recap Spec).

import { makeFlick } from "./flick.ts";
import { helpPage } from "./help.ts";
import { readFile } from "node:fs/promises";
import { ensureOwner, type LinkedAccount, members, removeMember } from "./accounts.ts";
import { fetchGameVersion, loadCatalog, storeSkins } from "./catalog.ts";
import { type CommandDeps, listenForCommands, liveSnapshot, type MemberCommands, registerCommands, shopFor } from "./commands.ts";
import { dripCommand, listenForPanel } from "./panel.ts";
import { drain, inFlight } from "./inflight.ts";
import { loadConfig } from "./config.ts";
import { createHttp, serveHttp } from "./http.ts";
import { createWeb, webKey, webSkins } from "./web.ts";
import { createPalettes } from "./palette.ts";
import { createDeathCommands, deathsCommand, listenForDeathCommands } from "./deathCommands.ts";
import { createEventFill } from "./eventFill.ts";
import { createEventStore, type MatchEvents, matchEvents } from "./events.ts";
import { kitProblems, KIT_PATCH } from "./kits.ts";
import { createMatchLog } from "./matchLog.ts";
import { withPerformance } from "./performance.ts";
import { roleOf, setRoleProfiles } from "./roles.ts";
import { createLock } from "./lock.ts";
import { Events } from "discord.js";
import { addSecret, log } from "./log.ts";
import { createMemberScheduler } from "./memberScheduler.ts";
import { createHenrik } from "./henrik.ts";
import { canStartLink, completeLink, fetchMemberShop, linkDeadText, type MemberDeps, memberSession } from "./members.ts";
import { checkDiscordSetup, createChannelPoster, type DiscordMessage, createPersonNotifier, DisallowedIntentsError, DiscordSetupError, startDiscord } from "./notify/discord.ts";
import type { Notifier } from "./notify/notifier.ts";
import { postShop, postStoredNight } from "./post.ts";
import { createCoach } from "./coach.ts";
import { S, setStrings } from "./strings.ts";
import { createGemini, DEFAULT_GEMINI_MODELS } from "./gemini.ts";
import { loadArt, renderJudgementCard, renderRecapCard, renderVerdictCard, setLegendText, warmArt } from "./notify/recapCard.ts";
import type { RecapInput } from "./notify/recapMessage.ts";
import { createReplayCommands, listenForReplays } from "./replayCommands.ts";
import { createRecapCommands, listenForRecapCommands, type RecapActions, recapCommand } from "./recapCommands.ts";
import { createMatchPicker } from "./matchPicker.ts";
import { createMatchCache, type Person } from "./recapLookup.ts";
import type { MatchRecap, RecapPlayer } from "./recap.ts";
import { type AppealCase, appealLine, cannedAppeal, type Captions, cannedCaptions, cannedJudgement, captions, type Judgement, judgementLine, pickVerdict, setVerdictLines, type Verdict } from "./verdict.ts";
import { onlyPing, blameCommand, judgementMessage, listenForVerdictCommands, postable, praiseCommand, verdictMessage } from "./verdictCommands.ts";
import { createRecapPoller, type PdApi } from "./recapPoll.ts";
import { createRecapScheduler, isPlayingValorant } from "./recapScheduler.ts";
import { authenticate } from "./riot/auth.ts";
import { buildSignInUrl, LoginDeadError } from "./riot/login.ts";
import { fetchHistory, fetchMatchDetails, fetchRrUpdates } from "./riot/matches.ts";
import { active, ensureOwnerEntry, logged, onRelink, onUnlink, type RosterEntry, type Standing } from "./roster.ts";
import { createScheduler } from "./scheduler.ts";
import { importKey } from "./secretbox.ts";
import { createSessionCache } from "./sessions.ts";
import { fetchShop, type ShopDeps, withLinks } from "./shop.ts";
import { loadState, saveState } from "./state.ts";
import { ensureWishlist, wishlistPath } from "./wishlist.ts";

const config = loadConfig();
addSecret(config.DISCORD_TOKEN);
addSecret(config.HEALTHCHECK_URL); // its path is the check's secret key

const state = await loadState();
if (await ensureWishlist(state, wishlistPath(config.RIOT_COOKIE_FILE))) await saveState(state);
const withLock = createLock();
const save = (s: typeof state) => saveState(s);

// Store skins for /wishlist autocomplete; reloaded after each run, since a run may refresh the catalog.
// The catalog also fills in links on shops saved before links existed (withLinks).
let catalog = await loadCatalog();
let skinList = storeSkins(catalog);
// The cards' agent icons and map splashes, downloaded ahead of time and kept on the data volume.
const warmCardArt = () =>
  void warmArt(catalog?.names ?? null)
    .then(({ have, of }) => log.info("card art ready", { have, of }))
    .catch((err: unknown) => log.warn("could not download the card art", { error: err }));
warmCardArt();
// The ability kits are a file: after a patch, an agent or ability it doesn't know is named once, and
// falls back to its name alone in the prompts (src/kits.ts).
let kitWarning = "";
const checkKits = () => {
  const problems = catalog?.names ? kitProblems(catalog.names) : [];
  const text = problems.join("; ");
  if (text && text !== kitWarning) log.warn("the ability kits need an update (src/agent-kits.json)", { kitsFrom: KIT_PATCH, problems: problems.slice(0, 10) });
  kitWarning = text;
};
checkKits();
const reloadSkinList = async () => {
  catalog = await loadCatalog();
  checkKits();
  skinList = storeSkins(catalog);
  warmCardArt();
};

const shopDeps: ShopDeps = {
  http: createHttp(),
  state,
  save,
  cookieFile: config.RIOT_COOKIE_FILE,
  shardOverride: config.RIOT_SHARD,
  // Keep the owner's Riot ID current for their shop post; saved with the run's snapshot. Recaps reuse
  // this session instead of signing in again (each sign-in rotates the owner's cookie).
  onSession: (session) => {
    const owner = state.accounts[config.DISCORD_OWNER_ID];
    if (owner && session.riotName) owner.riotName = session.riotName;
    sessions.put(OWNER_SESSION, session);
  },
};
const sessions = createSessionCache();
const OWNER_SESSION = "owner";

// Members (spec: Accounts) only with TOKEN_KEY, which seals their refresh tokens at rest.
if (config.TOKEN_KEY) addSecret(config.TOKEN_KEY);
const memberDeps: MemberDeps | null = config.TOKEN_KEY
  ? { http: shopDeps.http, key: await importKey(config.TOKEN_KEY), save: () => saveState(state) }
  : null;

// Recaps need the Presence Intent. If Discord refuses it, start as before, without recaps.
let recapOn = config.RECAP === "on";
const client = await startDiscord(config.DISCORD_TOKEN, { presences: recapOn })
  .catch(async (err: unknown) => {
    if (!(err instanceof DisallowedIntentsError)) throw err;
    log.error(`${err.message}. Starting without match recaps.`);
    recapOn = false;
    return startDiscord(config.DISCORD_TOKEN);
  })
  .catch((err: unknown) => {
    // discord.js says "An invalid token was provided." without echoing the token.
    log.error(`could not log in to Discord: ${err instanceof Error ? err.message : String(err)}. Check DISCORD_TOKEN.`);
    process.exit(1);
  });
log.info("connected to Discord", { as: client.user.tag });
try {
  await checkDiscordSetup(client, config.DISCORD_GUILD_ID, config.DISCORD_CHANNEL_ID);
  // Four commands; everything else is buttons, menus and forms (src/panel.ts).
  await registerCommands(client, config.DISCORD_GUILD_ID, [dripCommand, ...(recapOn ? [recapCommand, blameCommand, praiseCommand, deathsCommand] : [])]);
} catch (err) {
  log.error(`Discord setup: ${err instanceof DiscordSetupError ? err.message : String(err)}`);
  await client.destroy();
  process.exit(1);
}

// The owner is always in the account registry. The username lookup is best-effort.
// On a test bot (OWNER_SHOP=off) the owner has no shop of their own: they keep the admin role but
// link their Riot account like anyone else, so their registry entry is a member's, not the owner's.
const ownerShop = config.OWNER_SHOP === "on";
const ownerUser = await client.users.fetch(config.DISCORD_OWNER_ID).catch(() => null);
if (!ownerShop) {
  if (state.accounts[config.DISCORD_OWNER_ID]?.role === "owner") {
    delete state.accounts[config.DISCORD_OWNER_ID];
    await saveState(state);
  }
} else if (ensureOwner(state.accounts, { discordUserId: config.DISCORD_OWNER_ID, discordUsername: ownerUser?.username ?? "", puuid: state.puuid })) {
  await saveState(state);
}

// Everyone's shop goes in the channel with a ping; wishlist hits by DM. The owner's alerts stay in the channel.
const riotNameOf = (userId: string) => state.accounts[userId]?.riotName ?? null;
const notifier = createPersonNotifier(client, config.DISCORD_CHANNEL_ID, config.DISCORD_OWNER_ID, "channel", () => riotNameOf(config.DISCORD_OWNER_ID));

// One notifier per member, kept for the process, so the "allow DMs" note goes out once. A member's alerts go by DM.
const memberNotifiers = new Map<string, Notifier>();
const memberNotifier = (userId: string): Notifier => {
  let found = memberNotifiers.get(userId);
  if (!found) {
    found = createPersonNotifier(client, config.DISCORD_CHANNEL_ID, userId, "dm", () => riotNameOf(userId));
    memberNotifiers.set(userId, found);
  }
  return found;
};

/** The member's current entry, if they are still linked. Checked inside the lock, after any wait. */
function stillLinked(account: LinkedAccount): NonNullable<LinkedAccount["member"]> {
  const member = state.accounts[account.discordUserId] === account ? account.member : null;
  if (!member) throw new Error(`${account.discordUsername} unlinked before their run`);
  return member;
}

const memberCommands: MemberCommands | undefined = memberDeps
  ? {
      shopFor(userId) {
        const account = state.accounts[userId];
        if (account?.role !== "member" || !account.member) return null;
        return {
          currentSnapshot: () => withLinks(account.member?.snapshot ?? null, catalog),
          runShop: () =>
            withLock(async () => {
              stillLinked(account);
              const snapshot = await fetchMemberShop(account, memberDeps);
              await reloadSkinList();
              return snapshot;
            }),
          getWishlist: () => account.member?.wishlist ?? [],
          setWishlist: (entries) =>
            withLock(async () => {
              stillLinked(account).wishlist = entries;
              await saveState(state);
            }),
        };
      },
      startLink(userId) {
        const allowed = canStartLink(state.accounts, userId);
        return allowed.ok ? { ok: true, value: { url: buildSignInUrl() } } : allowed;
      },
      finishLink: (user, pasted) =>
        withLock(async () => {
          const linked = await completeLink(state.accounts, { discordUserId: user.id, discordUsername: user.username }, pasted, memberDeps);
          if (linked.ok) log.info("a member linked their Riot account", { member: linked.value.discordUsername });
          if (linked.ok && onRelink(state.recap.roster, user.id, linked.value.puuid, linked.value.riotName)) {
            sessions.drop(user.id); // signed in to the account they had before
            await saveState(state);
          }
          return linked.ok ? { ok: true, value: { riotName: linked.value.riotName } } : linked;
        }),
      unlink: (userId) =>
        withLock(async () => {
          const removed = removeMember(state.accounts, userId);
          if (removed.ok) {
            memberNotifiers.delete(userId);
            // Their recap entry goes with them, and so does any cached session (Match Recap Spec).
            onUnlink(state.recap.roster, userId);
            sessions.drop(userId);
            await saveState(state);
            log.info("a member unlinked", { member: removed.value.discordUsername });
          }
          return removed;
        }),
    }
  : undefined;

const commandDeps: CommandDeps = {
  ownerId: config.DISCORD_OWNER_ID,
  ownerShop,
  cookieFile: config.RIOT_COOKIE_FILE,
  currentSnapshot: () => withLinks(state.snapshot, catalog),
  runShop: () =>
    withLock(async () => {
      if (config.OWNER_SHOP === "off") throw new Error("this bot runs without an owner shop (OWNER_SHOP=off): link a Riot account to test shops");
      const snapshot = await fetchShop(shopDeps);
      await reloadSkinList();
      return snapshot;
    }),
  getWishlist: () => state.wishlist ?? [],
  setWishlist: (entries) =>
    withLock(async () => {
      state.wishlist = entries;
      await saveState(state);
    }),
  storeSkins: () => skinList,
  help: () => ({
    linking: memberDeps !== null,
    recaps: recapOn,
    shopChannelId: config.DISCORD_CHANNEL_ID,
    recapChannelId: config.RECAP_CHANNEL_ID ?? config.DISCORD_CHANNEL_ID,
  }),
  members: memberCommands,
  riotName: riotNameOf,
  catalog: () => catalog,
};
// The link form's button and the pasted address; everything else of the old commands is in the panel.
listenForCommands(client, commandDeps);

/** Who someone is to the bot: the owner, a linked member (with their PUUID), or nobody. */
const standing = (userId: string): Standing => {
  if (ownerShop && userId === config.DISCORD_OWNER_ID) return { kind: "owner", puuid: state.puuid };
  const account = state.accounts[userId];
  return account?.role === "member" && account.member ? { kind: "member", puuid: account.puuid } : { kind: "none" };
};

const healthcheckUrl = config.HEALTHCHECK_URL;
const scheduler = createScheduler({
  state,
  save,
  run: () => postShop({ state, save, withLock, fetchShop: () => fetchShop(shopDeps), notifier, afterFetch: reloadSkinList }),
  notifier,
  cookieFile: config.RIOT_COOKIE_FILE,
  heartbeat: healthcheckUrl
    ? async () => {
        const res = await fetch(healthcheckUrl, { signal: AbortSignal.timeout(10_000) });
        if (!res.ok) throw new Error(`healthcheck answered ${res.status}`);
      }
    : undefined,
});
// A test bot (OWNER_SHOP=off) has no owner cookie: nothing to run for the owner (spec: Environments).
if (config.OWNER_SHOP === "on") scheduler.start();

const memberScheduler = memberDeps
  ? createMemberScheduler({
      accounts: () => state.accounts,
      run: (account) =>
        postShop({
          state: account.member as NonNullable<LinkedAccount["member"]>,
          save: () => saveState(state),
          withLock,
          fetchShop: () => {
            stillLinked(account);
            return fetchMemberShop(account, memberDeps);
          },
          notifier: memberNotifier(account.discordUserId),
          afterFetch: reloadSkinList,
        }),
      notifyLinkDead: (account) => memberNotifier(account.discordUserId).sendAlert(linkDeadText()),
      save: () => saveState(state),
    })
  : null;
memberScheduler?.start();
// Night markets already in today's stored snapshots go out now, not after the next reset (members
// only run when their shop expires). No fetch: nothing signs in.
for (const account of Object.values(state.accounts)) {
  const member = account.role === "member" ? account.member : null;
  if (!member?.snapshot?.night) continue;
  void postStoredNight({ state: member, save: () => saveState(state), withLock, notifier: memberNotifier(account.discordUserId) }, member.snapshot);
}

// ---------- match recaps (Match Recap Spec) ----------

// Blame, praise and appeal lines: the owner's own (config/verdict-lines.json) and language, if set.
{
  const file = await readFile(config.VERDICT_LINES_FILE, "utf8").catch(() => null);
  let parsed: unknown = null;
  try {
    parsed = file ? JSON.parse(file) : null;
  } catch {
    log.warn("the verdict lines file isn't valid JSON; using the built-in lines", { path: config.VERDICT_LINES_FILE });
  }
  const used = setVerdictLines(parsed, config.VERDICT_LANGUAGE);
  // The legend card's words, from the same file's "legend" (any of them; the rest stay English).
  setLegendText((parsed as { legend?: unknown } | null)?.legend);
  // The recap's words (the message, the card, the buttons), from the same file's "ui".
  setStrings((parsed as { ui?: unknown } | null)?.ui);
  if (parsed || config.VERDICT_LANGUAGE) log.info("verdict lines", { language: used.language, ownLines: Boolean(parsed) });
}

let recapActions: RecapActions | null = null;
const recapScheduler = recapOn ? startRecaps() : null;

// Every tracked player's matches, for the web page's stats (src/matchLog.ts).
const matchLog = createMatchLog("data/matches.jsonl");
// Their rounds, for /deaths: one small file per match (src/events.ts).
const eventStore = createEventStore("data/events");
// The coach and the verdict lines know each player's usual role from it.
setRoleProfiles((puuid) => matchLog.profileOf(puuid));
void matchLog.rows().catch((err: unknown) => log.warn("the match log can't be read", { error: err }));
// Each skin picture's own colours for the web page's cards, worked out once in the background.
const palettes = createPalettes("data/palettes.json");

// The wishlist web page: live search with pictures, behind a private link from ♥ Wishlist.
const web =
  config.WEB_URL && config.TOKEN_KEY
    ? createWeb({
        baseUrl: config.WEB_URL,
        key: webKey(config.TOKEN_KEY),
        catalog: () => catalog,
        shopFor: (userId) => shopFor(userId, commandDeps),
        snapshotOf: (shop) => liveSnapshot(shop, commandDeps),
        shops: () =>
          [...(ownerShop ? [config.DISCORD_OWNER_ID] : []), ...members(state.accounts).map((a) => a.discordUserId)].flatMap((userId) => {
            const shop = shopFor(userId, commandDeps);
            const snapshot = shop ? liveSnapshot(shop, commandDeps) : null;
            return snapshot ? [{ userId, name: riotNameOf(userId), snapshot }] : [];
          }),
        matches: () => matchLog.rows(),
        puuidOf: (userId) => {
          const s = standing(userId);
          return s.kind === "none" ? null : s.puuid;
        },
        flick: makeFlick((userId) => {
          const user = client.users.cache.get(userId);
          return user?.globalName ?? user?.username ?? null;
        }),
        help: (userId) =>
          helpPage(commandDeps.help?.() ?? { linking: false, recaps: false, shopChannelId: config.DISCORD_CHANNEL_ID, recapChannelId: config.DISCORD_CHANNEL_ID }, { isOwner: userId === config.DISCORD_OWNER_ID, now: Date.now() }, (id) => {
            const channel = client.channels.cache.get(id);
            return channel && "name" in channel && typeof channel.name === "string" ? channel.name : null;
          }),
        settings: {
          get: (userId) => {
            const entry = state.recap.roster[userId];
            return {
              recap: entry ? { enabled: entry.enabled, trigger: entry.trigger, tier: entry.tier } : null,
              recapsOn: Boolean(recapOn && recapActions),
              dead: Boolean(state.accounts[userId]?.member?.linkDeadNotified),
            };
          },
          act: async (userId, action) => {
            if (!recapActions) return S().actRecapsOff;
            if (action === "on") return recapActions.on(userId);
            if (action === "off") return recapActions.off(userId);
            if (action === "leave") return recapActions.leave(userId);
            return recapActions.trigger(userId, action);
          },
        },
        palette: palettes.get,
        paletteVersion: palettes.version,
        webDir: "web",
        fontDir: process.env.FONT_DIR ?? "fonts",
      })
    : null;
const webServer = web ? serveHttp(config.WEB_PORT, web.handle) : null;
if (web) void palettes.fill(webSkins(catalog).flatMap((s) => (s.i ? [s.i] : [])));
if (config.WEB_URL && !config.TOKEN_KEY) log.warn("WEB_URL is set but TOKEN_KEY isn't: the wishlist page is off");

// /drip: the panel, and the menus under shop posts.
const shopPoster = createChannelPoster(client, config.DISCORD_CHANNEL_ID);
listenForPanel(client, {
  commands: commandDeps,
  recap: recapActions,
  roster: () => state.recap.roster,
  standing,
  riotNameOf,
  linkDead: (userId) => Boolean(state.accounts[userId]?.member?.linkDeadNotified),
  canFollow: Boolean(recapOn && config.HENRIK_API_KEY),
  ...(web ? { wishlistLink: (userId: string) => web.linkFor(userId) } : {}),
  help: () => commandDeps.help?.() ?? { linking: false, recaps: false, shopChannelId: config.DISCORD_CHANNEL_ID, recapChannelId: config.DISCORD_CHANNEL_ID },
  announce: async (content, embeds) => void (await shopPoster.post({ content, embeds, allowedMentions: { parse: [] } })),
});

function startRecaps() {
  const http = shopDeps.http;
  const henrik = config.HENRIK_API_KEY ? createHenrik({ http, key: config.HENRIK_API_KEY }) : null;
  const poster = createChannelPoster(client, config.RECAP_CHANNEL_ID ?? config.DISCORD_CHANNEL_ID);
  const roster = state.recap.roster;

  // The owner is on the roster by default (off stays off once they turn it off).
  if (ensureOwnerEntry(roster, { discordUserId: config.DISCORD_OWNER_ID, puuid: state.puuid, riotName: riotNameOf(config.DISCORD_OWNER_ID) })) void saveState(state);

  // X-Riot-ClientVersion from the catalog (refreshed by the shop), else asked once an hour.
  let fetchedVersion: { value: string; at: number } | null = null;
  const clientVersion = async () => {
    if (catalog?.gameVersion.riotClientVersion) return catalog.gameVersion.riotClientVersion;
    if (!fetchedVersion || Date.now() - fetchedVersion.at > 3_600_000) fetchedVersion = { value: (await fetchGameVersion(http)).riotClientVersion, at: Date.now() };
    return fetchedVersion.value;
  };

  const keyOf = (entry: RosterEntry) => (entry.discordUserId === config.DISCORD_OWNER_ID ? OWNER_SESSION : entry.discordUserId);
  // A session per linked person, minted under the run lock so it never overlaps a shop run's sign-in.
  const pd: PdApi = {
    session: (entry) =>
      sessions.get(keyOf(entry), () =>
        withLock(async () => {
          if (entry.discordUserId === config.DISCORD_OWNER_ID) return authenticate(shopDeps);
          const account = state.accounts[entry.discordUserId];
          if (!memberDeps || !account?.member) throw new LoginDeadError("not linked any more");
          // Known dead (the member was told to link again): don't knock on Riot with it every poll.
          if (account.member.linkDeadNotified) throw new LoginDeadError("the sign-in is no longer valid (known; waiting for them to link again)");
          return memberSession(account, memberDeps);
        }),
      ),
    dropSession: (entry) => sessions.drop(keyOf(entry)),
    history: async (s, count) => fetchHistory(http, s, await clientVersion(), s.puuid, count),
    details: async (s, matchId) => fetchMatchDetails(http, s, await clientVersion(), matchId),
    rr: async (s) => fetchRrUpdates(http, s, await clientVersion()),
  };

  // The recap card: art from valorant-api.com, drawn with Satori and resvg. Bounded, so a slow
  // render never holds a recap back for long; a failure falls back to the text recap.
  const card = async (input: RecapInput): Promise<Uint8Array | null> => {
    const render = (async () => {
      const art = await loadArt(input.recap, input.names);
      return (await renderRecapCard({ ...input, art, timeZone: process.env.TZ })).png;
    })();
    const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), 30_000));
    return Promise.race([render, timeout]);
  };

  // The coach: Gemini's tips under each recap, when GEMINI_API_KEY is set. Bounded like the card.
  const gemini = config.GEMINI_API_KEY ? createGemini({ key: config.GEMINI_API_KEY, model: config.GEMINI_MODEL }) : null;
  const coach = gemini && config.GEMINI_API_KEY ? createCoach({ key: config.GEMINI_API_KEY, gemini }) : null;
  const tips = coach
    ? (input: RecapInput) =>
        Promise.race([coach.tips(input.recap, input.tracked, input.names), new Promise<Record<string, string>>((resolve) => setTimeout(() => resolve({}), 45_000))])
    : undefined;

  // Praise and blame (src/verdict.ts): captions (Gemini, else built-in lines), the card, the pings.
  const buildVerdict = async (v: Verdict, variant = 0): Promise<DiscordMessage> => {
    const known = people();
    const inMatch = known.filter((p) => v.recap.players.some((x) => x.puuid === p.puuid));
    const discordIds = Object.fromEntries(inMatch.map((p) => [p.puuid, p.discordUserId]));
    const riotNames = Object.fromEntries(inMatch.flatMap((p) => (p.riotName ? [[p.puuid, p.riotName]] : [])));
    const names = catalog?.names ?? null;
    const nameOf = (p: RecapPlayer) => (p.riotName ?? riotNames[p.puuid] ?? names?.agents[p.agentId] ?? "Player").split("#")[0] as string;
    const lines = await Promise.race([captions(v, names, nameOf, gemini, variant), new Promise<Captions>((resolve) => setTimeout(() => resolve(cannedCaptions(v, nameOf, variant)), 40_000))]);
    const png = await Promise.race([
      (async () => renderVerdictCard({ verdict: v, captions: lines, names, riotNames, art: await loadArt(v.recap, names) }))(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 30_000)),
    ]).catch((err: unknown) => {
      log.warn("verdict card failed; posting the text", { error: err });
      return null;
    });
    return verdictMessage(v, lines, png, discordIds, nameOf, names);
  };

  // Matches read through Riot lack the Performance Score: it's added from HenrikDev before they're judged.
  const topUp = (recap: MatchRecap) => withPerformance(recap, henrik, config.RIOT_SHARD ?? "ap");

  /** What's kept of a match's rounds for these players. */
  const roundsOf = (recap: MatchRecap, puuids: string[]): MatchEvents | null => {
    const names = catalog?.names ?? null;
    const byAgent = new Map(recap.players.map((p) => [p.agentId, p]));
    const map = recap.mapName ?? names?.maps[recap.mapId] ?? names?.maps[recap.mapId.toLowerCase()] ?? recap.mapId;
    return matchEvents(recap, puuids, { agent: (id) => names?.agents[id] ?? "?", role: (id) => (byAgent.has(id) ? roleOf(byAgent.get(id) as RecapPlayer, names) : null), map });
  };

  const poller = createRecapPoller({
    topUp,
    linked: () => people().filter((p) => p.linked),
    recap: state.recap,
    save: () => saveState(state),
    queues: config.RECAP_QUEUES.split(","),
    names: () => catalog?.names ?? null,
    pd,
    henrik,
    post: poster.post,
    edit: poster.edit,
    card,
    tips,
    remember: (recap, rr) => {
      lookup.cache.set(recap);
      // The stats page's history: tracked players only, never the rest of the lobby.
      const discordIds = logged(state.recap.roster);
      const rrAfter = Object.fromEntries(Object.entries(rr).flatMap(([puuid, r]) => (typeof r === "object" ? [[puuid, r.after]] : [])));
      void matchLog.add(recap, new Set(Object.keys(discordIds)), catalog?.names ?? null, { discordIds, rrAfter }).catch((err: unknown) => log.warn("match log write failed", { error: err }));
      const events = roundsOf(recap, Object.keys(discordIds));
      if (events) void eventStore.save(events).catch((err: unknown) => log.warn("round events write failed", { error: err }));
    },
    // After a match with two or more tracked teammates: MVP and bottom frag, as a reply to the recap.
    verdict:
      config.RECAP_VERDICT === "on"
        ? async (recap, tracked, recapMessageId) => {
            const v = pickVerdict(recap, tracked, "both");
            if (v?.pool !== "squad") return;
            const post = await postable({ kind: "verdict", v, header: "The squad's verdict" }, { build: buildVerdict, buildJudgement });
            // Friends without recaps on are named, not pinged: only the roster agreed to automatic pings.
            await poster.post({ ...post, allowedMentions: onlyPing(post.allowedMentions, active(state.recap.roster).map((e) => e.discordUserId)), replyTo: recapMessageId });
            log.info("verdict posted", { match: recap.matchId.slice(0, 8), squad: v.ranked.length });
          }
        : undefined,
  });
  const scheduler = createRecapScheduler({
    entries: () => active(state.recap.roster),
    sourceOf: (entry) => (entry.tier === "followed" ? "henrik" : "pd"),
    poll: poller.poll,
  });

  /** Everyone the bot knows, for /recap show: linked people (own session), then followed friends. */
  const people = (): Person[] => {
    const out: Person[] = [];
    for (const a of Object.values(state.accounts)) {
      const puuid = a.role === "owner" ? (a.puuid ?? state.puuid) : a.member ? a.puuid : null;
      if (puuid) out.push({ discordUserId: a.discordUserId, discordUsername: a.discordUsername || null, riotName: a.riotName, puuid, linked: true, region: null });
    }
    for (const e of Object.values(state.recap.roster)) {
      if (e.tier !== "followed" || out.some((p) => p.puuid === e.puuid)) continue;
      out.push({ discordUserId: e.discordUserId, discordUsername: client.users.cache.get(e.discordUserId)?.username ?? null, riotName: e.riotName, puuid: e.puuid, linked: false, region: e.region });
    }
    return out;
  };

  // Match details are shared by /recap show, /praise, /blame and the match picker: a finished match never changes.
  const lookup = { pd, henrik, cache: createMatchCache(), topUp };
  const matchPicker = createMatchPicker({ people, lookup, names: () => catalog?.names ?? null });
  recapActions = createRecapCommands({
      ownerId: config.DISCORD_OWNER_ID,
      roster: () => state.recap.roster,
      save: () => withLock(() => saveState(state)),
      standing,
      riotNameOf,
      henrik,
      announce: async (text) => void (await poster.post({ content: text, embeds: [], allowedMentions: { parse: [] } })),
      people,
      lookup,
      matchPicker,
      names: () => catalog?.names ?? null,
      card,
      tips,
    });
  listenForRecapCommands(client, recapActions);

  listenForReplays(client, createReplayCommands({ roster: () => state.recap.roster, events: eventStore, names: () => catalog?.names ?? null, userName: (id) => client.users.cache.get(id)?.username ?? null }));
  listenForDeathCommands(client, createDeathCommands({ roster: () => state.recap.roster, events: eventStore, names: () => catalog?.names ?? null, userName: (id) => client.users.cache.get(id)?.username ?? null }));

  // Matches logged before rounds were kept, one a minute: at most 3 of HenrikDev's 20 units, so recaps never wait for it.
  if (henrik) {
    const fillOne = createEventFill({
      rows: () => matchLog.rows(),
      events: eventStore,
      on: () => new Set(Object.keys(logged(state.recap.roster))),
      match: (matchId) => henrik.match(config.RIOT_SHARD ?? "ap", matchId),
      read: roundsOf,
      fillLog: (recap, puuids) => matchLog.add(recap, puuids, catalog?.names ?? null, { discordIds: logged(state.recap.roster) }),
    });
    const timer = setInterval(() => void fillOne().catch((err: unknown) => log.warn("filling in older matches failed", { error: err })), 60_000);
    timer.unref();
  }

  // /praise and /blame: the squad is who's in the caller's voice channel, else everyone the bot knows.
  const voiceMates = (userId: string): string[] | null => {
    const g = client.guilds.cache.get(config.DISCORD_GUILD_ID);
    const channelId = g?.voiceStates.cache.get(userId)?.channelId;
    if (!g || !channelId) return null;
    return [...g.voiceStates.cache.values()].filter((s) => s.channelId === channelId).map((s) => s.id);
  };
  const buildJudgement = async (j: Judgement, variant = 0): Promise<DiscordMessage> => {
    const known = people();
    const inMatch = known.filter((p) => j.recap.players.some((x) => x.puuid === p.puuid));
    const discordIds = Object.fromEntries(inMatch.map((p) => [p.puuid, p.discordUserId]));
    const riotNames = Object.fromEntries(inMatch.flatMap((p) => (p.riotName ? [[p.puuid, p.riotName]] : [])));
    const names = catalog?.names ?? null;
    const nameOf = (p: RecapPlayer) => (p.riotName ?? riotNames[p.puuid] ?? names?.agents[p.agentId] ?? "Player").split("#")[0] as string;
    const line = await Promise.race([judgementLine(j, names, nameOf, gemini, variant), new Promise<string>((resolve) => setTimeout(() => resolve(cannedJudgement(j, nameOf, variant)), 40_000))]);
    const png = await Promise.race([
      (async () => renderJudgementCard({ judgement: j, line, names, riotNames, art: await loadArt(j.recap, names) }))(),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 30_000)),
    ]).catch((err: unknown) => {
      log.warn("judgement card failed; posting the text", { error: err });
      return null;
    });
    return judgementMessage(j, line, png, discordIds, nameOf);
  };
  const appeal = async (c: AppealCase, variant = 0): Promise<string> => {
    const names = catalog?.names ?? null;
    const riotNames = Object.fromEntries(people().flatMap((p) => (p.riotName ? [[p.puuid, p.riotName]] : [])));
    const nameOf = (p: RecapPlayer) => (p.riotName ?? riotNames[p.puuid] ?? names?.agents[p.agentId] ?? "Player").split("#")[0] as string;
    return Promise.race([appealLine(c, names, nameOf, gemini, variant), new Promise<string>((resolve) => setTimeout(() => resolve(cannedAppeal(c, nameOf, variant)), 40_000))]);
  };
  listenForVerdictCommands(client, { people, lookup, voiceMates, build: buildVerdict, buildJudgement, appeal, matchPicker, names: () => catalog?.names ?? null, tips });

  // Presence decides when to poll. Seed it from who is playing right now, then follow the updates.
  const guild = client.guilds.cache.get(config.DISCORD_GUILD_ID);
  for (const presence of guild?.presences.cache.values() ?? []) scheduler.presence(presence.userId, isPlayingValorant(presence.activities));
  client.on(Events.PresenceUpdate, (_old, presence) => {
    // Spike S1: what the owner's presence looks like over a real session (their own, nobody else's).
    if (presence.userId === config.DISCORD_OWNER_ID) {
      log.info("owner presence", { activities: presence.activities.map((a) => ({ name: a.name, type: a.type, applicationId: a.applicationId })) });
    }
    scheduler.presence(presence.userId, isPlayingValorant(presence.activities));
  });
  scheduler.start();
  return scheduler;
}

log.info("running; press Ctrl+C to stop", {
  version: config.DEPLOY_SHA?.slice(0, 7) ?? "local",
  ownerShop: config.OWNER_SHOP,
  linking: memberDeps ? "on" : "off (no TOKEN_KEY)",
  web: web ? `on (port ${config.WEB_PORT})` : "off",
  members: members(state.accounts).length,
  recaps: recapOn ? `on (${active(state.recap.roster).length} on the roster)` : "off",
  coach: recapOn && config.GEMINI_API_KEY ? `on (${config.GEMINI_MODEL ?? DEFAULT_GEMINI_MODELS.join(" > ")})` : "off",
});

// Docker stops containers with SIGTERM (compose gives 40 s). Stop the timers, let slash commands
// still being answered finish (up to 25 s), then close the gateway connection cleanly.
let shuttingDown = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (shuttingDown) return;
    shuttingDown = true;
    log.info(`${signal}: shutting down`, { commandsInFlight: inFlight() });
    scheduler.stop();
    memberScheduler?.stop();
    recapScheduler?.stop();
    webServer?.stop();
    void drain(25_000)
      .then((finished) => {
        if (!finished) log.warn("shutting down with commands still unanswered", { commandsInFlight: inFlight() });
      })
      .then(() => client.destroy())
      .finally(() => process.exit(0));
  });
}
