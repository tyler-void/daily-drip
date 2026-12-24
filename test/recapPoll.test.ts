import { expect, test } from "bun:test";
import type { Henrik } from "../src/henrik.ts";
import type { DiscordMessage } from "../src/notify/discord.ts";
import type { MatchRecap, RecapPlayer } from "../src/recap.ts";
import { createRecapPoller, GIVE_UP_NOT_READY_MS, GIVE_UP_RR_MS, type PdApi } from "../src/recapPoll.ts";
import type { Session } from "../src/riot/auth.ts";
import { type HistoryEntry, MatchNotReadyError, type RrUpdate } from "../src/riot/matches.ts";
import { BadClaimsError } from "../src/riot/store.ts";
import { join, type Roster, turnOn } from "../src/roster.ts";
import { emptyRecapState, type RecapState } from "../src/state.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-11-25T12:00:00Z");
const OWNER = "100000000000000001";
const MEMBER = "200000000000000002";
const FRIEND = "300000000000000003";

const player = (puuid: string, teamId = "Blue"): RecapPlayer => ({
  puuid, riotName: `${puuid}#1`, teamId, partyId: null, agentId: "x", tier: 13, kills: 10, deaths: 5, assists: 2, acs: 200, hsPercent: 20, adr: 140,
});
const match = (id: string, queue = "competitive", completed = true, startedAt = new Date(T0 - 40 * MIN).toISOString()): MatchRecap => ({
  matchId: id, mapId: "/Game/Maps/Ascent/Ascent", queue, startedAt, lengthMinutes: 35, completed, rounds: 22,
  teams: [{ teamId: "Blue", won: true, roundsWon: 13 }, { teamId: "Red", won: false, roundsWon: 9 }],
  players: [player("p-owner"), player("p-member"), player("p-friend", "Red"), player("p-rando", "Red")],
});
const hist = (m: MatchRecap): HistoryEntry => ({ matchId: m.matchId, startedAt: m.startedAt, queue: m.queue });
const session = (puuid: string, n = 1): Session => ({ accessToken: `AT${n}`, idToken: "", entitlementsToken: "", puuid, shard: "ap", riotName: null });

function rosterWithOwnerAndMember(): Roster {
  const roster: Roster = {};
  turnOn(roster, OWNER, { kind: "owner", puuid: "p-owner" }, "Owner#1", new Date(T0 - 60 * MIN));
  turnOn(roster, MEMBER, { kind: "member", puuid: "p-member" }, "Member#1", new Date(T0 - 60 * MIN));
  return roster;
}

/** Fake Riot pd: per-PUUID history, match details and RR, with switches for the failure paths. */
function fakePd(opts: { matches: MatchRecap[]; rr?: Record<string, RrUpdate[]> }) {
  const calls: string[] = [];
  let staleOnce = false;
  let sessions = 0;
  const pd: PdApi & { staleOnce(): void; calls: string[] } = {
    calls,
    staleOnce: () => (staleOnce = true),
    async session(entry) {
      calls.push(`session:${entry.puuid}`);
      return session(entry.puuid, ++sessions);
    },
    dropSession(entry) {
      calls.push(`drop:${entry.puuid}`);
    },
    async history(s) {
      calls.push(`history:${s.puuid}`);
      if (staleOnce) {
        staleOnce = false;
        throw new BadClaimsError("E10: 401");
      }
      return opts.matches.filter((m) => m.players.some((p) => p.puuid === s.puuid)).map(hist);
    },
    async details(_s, id) {
      const m = opts.matches.find((x) => x.matchId === id);
      if (!m) throw new MatchNotReadyError("E11: 404");
      return m;
    },
    async rr(s) {
      return opts.rr?.[s.puuid] ?? [];
    },
  };
  return pd;
}

function setup(roster: Roster, pd: PdApi | null, henrik: Henrik | null = null, extra: Partial<Parameters<typeof createRecapPoller>[0]> = {}) {
  let t = T0;
  const recap: RecapState = { ...emptyRecapState(), roster };
  const posts: DiscordMessage[] = [];
  const edits: { id: string; message: DiscordMessage }[] = [];
  const poller = createRecapPoller({
    recap,
    save: async () => {},
    queues: ["competitive", "unrated", "swiftplay"],
    names: () => null,
    pd,
    henrik,
    post: async (m) => {
      posts.push(m);
      return `msg-${posts.length}`;
    },
    edit: async (id, message) => void edits.push({ id, message }),
    now: () => t,
    ...extra,
  });
  return { poller, recap, posts, edits, advance: (ms: number) => (t += ms) };
}

const rrUpdate = (matchId: string, earned: number): RrUpdate => ({ matchId, earned, after: 45, tierAfter: 13, tierBefore: 13 });

test("one recap per match for every roster member in it; RR now for one, pending for the other", async () => {
  const m = match("m-1");
  const pd = fakePd({ matches: [m], rr: { "p-owner": [rrUpdate("m-1", 21)] } });
  const x = setup(rosterWithOwnerAndMember(), pd);
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(x.posts).toHaveLength(1);
  const d = x.posts[0]!.embeds[0]!.description!;
  expect(d).toContain("+21 RR");
  expect(d).toContain("RR …");
  expect(x.recap.postedMatches[0]).toMatchObject({ matchId: "m-1", messageId: "msg-1", rrPending: ["p-member"], tracked: ["p-owner", "p-member"], late: false });
  expect(x.recap.lastSeenMatch["p-owner"]).toBe("m-1");
  // Both are on the roster, so both are mentioned and pinged.
  expect(x.posts[0]!.content).toBe(`<@${OWNER}> <@${MEMBER}>`);
  expect(x.posts[0]!.allowedMentions).toEqual({ users: [OWNER, MEMBER] });
});

test("the member's later poll doesn't post it again, and fills in their RR by editing", async () => {
  const m = match("m-1");
  const rr: Record<string, RrUpdate[]> = { "p-owner": [rrUpdate("m-1", 21)] };
  const x = setup(rosterWithOwnerAndMember(), fakePd({ matches: [m], rr }));
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  rr["p-member"] = [rrUpdate("m-1", -18)];
  await x.poller.poll(x.recap.roster[MEMBER]!, { sweep: false });
  expect(x.posts).toHaveLength(1);
  expect(x.edits).toHaveLength(1);
  expect(x.edits[0]!.id).toBe("msg-1");
  expect(x.edits[0]!.message.embeds[0]!.description).toContain("-18 RR");
  expect(x.recap.postedMatches[0]!.rrPending).toEqual([]);
});

test("RR that never arrives is dropped after 15 minutes", async () => {
  const x = setup(rosterWithOwnerAndMember(), fakePd({ matches: [match("m-1")] }));
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  x.advance(GIVE_UP_RR_MS);
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(x.edits).toHaveLength(1);
  expect(x.edits[0]!.message.embeds[0]!.description).not.toContain("RR");
  expect(x.recap.postedMatches[0]!.rrPending).toEqual([]);
});

test("a match Riot hasn't finished is retried next poll, and given up on after 30 minutes", async () => {
  const unfinished = match("m-1", "competitive", false);
  const x = setup(rosterWithOwnerAndMember(), fakePd({ matches: [unfinished] }));
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(x.posts).toHaveLength(0);
  expect(x.recap.lastSeenMatch["p-owner"]).toBeUndefined();
  x.advance(GIVE_UP_NOT_READY_MS);
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(x.posts).toHaveLength(0);
  expect(x.recap.lastSeenMatch["p-owner"]).toBe("m-1");
});

test("other queues, and matches from before the person joined the roster, are skipped but marked seen", async () => {
  const dm = match("m-dm", "deathmatch");
  const old = match("m-old", "competitive", true, new Date(T0 - 120 * MIN).toISOString()); // the roster entries were added at T0 - 60 min
  const x = setup(rosterWithOwnerAndMember(), fakePd({ matches: [dm, old] }));
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(x.posts).toHaveLength(0);
  expect(x.recap.lastSeenMatch["p-owner"]).toBe("m-dm");
});

test("someone switched off isn't in the recap; with nobody on, nothing is posted", async () => {
  const roster = rosterWithOwnerAndMember();
  roster[MEMBER]!.enabled = false;
  const x = setup(roster, fakePd({ matches: [match("m-1")] }));
  await x.poller.poll(roster[OWNER]!, { sweep: false });
  expect(x.recap.postedMatches[0]!.tracked).toEqual(["p-owner"]);
  roster[OWNER]!.enabled = false;
  const y = setup(roster, fakePd({ matches: [match("m-2")] }));
  await y.poller.poll(roster[OWNER]!, { sweep: false });
  expect(y.posts).toHaveLength(0);
});

test("a stale session (401 / BAD_CLAIMS) is dropped and the call retried once", async () => {
  const pd = fakePd({ matches: [match("m-1")] });
  pd.staleOnce();
  const x = setup(rosterWithOwnerAndMember(), pd);
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(pd.calls.slice(0, 4)).toEqual(["session:p-owner", "history:p-owner", "drop:p-owner", "session:p-owner"]);
  expect(x.posts).toHaveLength(1);
});

test("a followed friend goes through HenrikDev, RR from their MMR history", async () => {
  const roster: Roster = {};
  join(roster, FRIEND, { kind: "none" }, { puuid: "p-friend", riotName: "Friend#3", region: "ap" }, new Date(T0 - 60 * MIN));
  const m = match("m-9");
  const henrik: Henrik = {
    account: async () => null,
    newestMatch: async () => m,
    matches: async () => [m],
    rrHistory: async () => [rrUpdate("m-9", 15)],
    match: async () => null,
  };
  const x = setup(roster, null, henrik);
  await x.poller.poll(roster[FRIEND]!, { sweep: false });
  expect(x.posts).toHaveLength(1);
  expect(x.posts[0]!.embeds[0]!.description).toContain("+15 RR");
  expect(x.recap.postedMatches[0]!.rrPending).toEqual([]);
});

test("the sweep marks finds late, doesn't repost, and doesn't move the last-seen marker", async () => {
  const x = setup(rosterWithOwnerAndMember(), fakePd({ matches: [match("m-1")] }));
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: true });
  expect(x.recap.postedMatches[0]!.late).toBe(true);
  expect(x.posts[0]!.embeds[0]!.footer?.text).toContain("late");
  expect(x.recap.lastSeenMatch["p-owner"]).toBeUndefined();
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: true });
  expect(x.posts).toHaveLength(1);
});

test("a failed post records nothing, so the next poll tries again", async () => {
  const roster = rosterWithOwnerAndMember();
  const recap: RecapState = { ...emptyRecapState(), roster };
  let fail = true;
  const posts: DiscordMessage[] = [];
  const poller = createRecapPoller({
    recap, save: async () => {}, queues: ["competitive"], names: () => null, pd: fakePd({ matches: [match("m-1")] }), henrik: null,
    post: async (m) => {
      if (fail) throw new Error("Discord 500");
      posts.push(m);
      return "msg-1";
    },
    edit: async () => {},
    now: () => T0,
  });
  await expect(poller.poll(roster[OWNER]!, { sweep: false })).rejects.toThrow("Discord 500");
  expect(recap.postedMatches).toEqual([]);
  expect(recap.lastSeenMatch["p-owner"]).toBeUndefined();
  fail = false;
  await poller.poll(roster[OWNER]!, { sweep: false });
  expect(posts).toHaveLength(1);
});

test("two tracked teammates get the verdict as a reply to their recap; a tracked player alone doesn't", async () => {
  const calls: { match: string; tracked: string[]; replyTo: string }[] = [];
  const verdict = async (recap: MatchRecap, tracked: string[], replyTo: string) => void calls.push({ match: recap.matchId, tracked, replyTo });
  const together = setup(rosterWithOwnerAndMember(), fakePd({ matches: [match("m-1")] }), null, { verdict });
  await together.poller.poll(together.recap.roster[OWNER]!, { sweep: false });
  expect(calls).toEqual([{ match: "m-1", tracked: ["p-owner", "p-member"], replyTo: "msg-1" }]);

  calls.length = 0;
  const apart = { ...match("m-2"), players: [player("p-owner"), player("p-member", "Red"), player("p-x"), player("p-y", "Red")] };
  const split = setup(rosterWithOwnerAndMember(), fakePd({ matches: [apart] }), null, { verdict });
  await split.poller.poll(split.recap.roster[OWNER]!, { sweep: false });
  expect(split.posts).toHaveLength(1);
  expect(calls).toEqual([]);
});

test("a failing verdict doesn't undo the recap", async () => {
  const x = setup(rosterWithOwnerAndMember(), fakePd({ matches: [match("m-1")] }), null, { verdict: async () => { throw new Error("boom"); } });
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(x.recap.postedMatches[0]?.matchId).toBe("m-1");
});

test("a match read through Riot is topped up before it's posted, judged and logged; late RR reaches the log", async () => {
  const m = match("m-1");
  const rr: Record<string, RrUpdate[]> = {};
  const logged: [number | null | undefined, unknown][] = [];
  const judged: (number | null | undefined)[] = [];
  const x = setup(rosterWithOwnerAndMember(), fakePd({ matches: [m], rr }), null, {
    topUp: async (r) => ({ ...r, players: r.players.map((p) => ({ ...p, perf: 250 })) }),
    remember: (r, now) => void logged.push([r.players[0]!.perf, now["p-owner"]]),
    verdict: async (r) => void judged.push(r.players[0]!.perf),
  });
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(judged).toEqual([250]);
  expect(logged).toEqual([[250, "pending"]]);
  rr["p-owner"] = [rrUpdate("m-1", 21)];
  x.advance(5 * MIN);
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(logged.at(-1)).toEqual([250, rrUpdate("m-1", 21)]);
});

test("linked friends on a roster member's team are shown, coached and judged with them, and never pinged", async () => {
  const m = { ...match("m-1"), players: [player("p-owner"), { ...player("p-friend1"), riotName: null }, player("p-off"), player("p-off2"), player("p-rando"), player("p-enemy", "Red")] };
  const pd = fakePd({ matches: [m], rr: {} });
  const roster: Roster = {};
  turnOn(roster, OWNER, { kind: "owner", puuid: "p-owner" }, "Owner#1", new Date(T0 - 60 * MIN));
  turnOn(roster, MEMBER, { kind: "member", puuid: "p-off" }, "Off#1", new Date(T0 - 60 * MIN));
  roster[MEMBER]!.enabled = false; // switched recaps off, then linked another account (p-off2): out of this too
  const pending: string[][] = [];
  const coached: string[][] = [];
  const judged: string[][] = [];
  const x = setup(roster, pd, null, {
    linked: () => [["p-owner", OWNER], ["p-friend1", "4"], ["p-off2", MEMBER], ["p-enemy", "5"], ["p-elsewhere", "6"]].map(([puuid, discordUserId]) => ({ puuid: puuid!, discordUserId: discordUserId!, riotName: `${puuid}#1` })),
    tips: async (input) => (coached.push(input.tracked), { "p-friend1": "Trade more." }),
    verdict: async (_recap, tracked) => void judged.push(tracked),
    remember: (_recap, rr) => void pending.push(Object.keys(rr)),
  });
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  const post = x.posts[0]!;
  expect(coached[0]).toEqual(["p-owner", "p-friend1"]);
  expect(judged).toEqual([["p-owner", "p-friend1"]]);
  expect(pending[0]).toEqual(["p-owner"]); // RR is only read for the roster
  expect(post.embeds[0]!.description).toContain("**p-friend1**");
  expect(post.embeds[0]!.description).toContain("Trade more.");
  expect(post.content).toBe(`<@${OWNER}>`);
  expect(post.allowedMentions).toEqual({ users: [OWNER] });
  expect(x.recap.postedMatches[0]).toMatchObject({ tracked: ["p-owner"], friends: ["p-friend1"], rrPending: ["p-owner"] });
  // The edit when RR arrives (or never does) keeps them.
  x.advance(20 * MIN);
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false });
  expect(x.edits.at(-1)!.message.embeds[0]!.description).toContain("**p-friend1**");
  expect(x.edits.at(-1)!.message.allowedMentions).toEqual({ users: [OWNER] });
});

test("without friends in the match, a recap is as before", async () => {
  const x = setup(rosterWithOwnerAndMember(), fakePd({ matches: [match("m-1")] }), null, { linked: () => [{ puuid: "p-owner", discordUserId: OWNER, riotName: null }, { puuid: "p-friend", discordUserId: FRIEND, riotName: null }] });
  await x.poller.poll(x.recap.roster[OWNER]!, { sweep: false }); // p-friend is linked, but on the other team
  expect(x.recap.postedMatches[0]).not.toHaveProperty("friends");
});

test("the lines about their rounds: at first post and after the RR edit, for people with recaps on only, and the rounds aren't kept", async () => {
  const kill = (victim: string) => ({ round: 0, time: 5, killer: "p-rando", victim, at: [0, 0] as [number, number], where: { "p-owner": [9000, 9000] as [number, number], "p-pal": [9000, 9000] as [number, number] } });
  const base = match("m-1");
  const stats = Object.fromEntries(["p-owner", "p-pal"].map((p) => [p, { dealt: 30, hits: [1, 2, 0] as [number, number, number], hitWho: 1, weapon: "Vandal", away: false }]));
  const m: MatchRecap = { ...base, players: [player("p-owner"), player("p-pal"), player("p-rando", "Red")], roundLog: { rounds: [{ attackers: "Blue", winner: "Red", stats }], kills: [kill("p-pal")] } };
  const roster: Roster = {};
  turnOn(roster, OWNER, { kind: "owner", puuid: "p-owner" }, "Owner#1", new Date(T0 - 60 * MIN));
  const rr: Record<string, RrUpdate[]> = {};
  const seen: { recap: MatchRecap; where: string }[] = [];
  const x = setup(roster, fakePd({ matches: [base], rr }), null, {
    topUp: async () => m, // linked players' rounds come with HenrikDev's scores
    linked: () => [{ discordUserId: FRIEND, discordUsername: "pal", puuid: "p-pal", riotName: "Pal#1", linked: true, region: null }] as never,
    verdict: async (recap) => void seen.push({ recap, where: "verdict" }),
    remember: (recap) => void seen.push({ recap, where: "remember" }),
  });
  await x.poller.poll(roster[OWNER]!, { sweep: false });
  const lines = (d: DiscordMessage) => (d.embeds[0]!.description!.match(/🎯/g) ?? []).length;
  expect(x.recap.postedMatches[0]!.friends).toEqual(["p-pal"]);
  expect(lines(x.posts[0]!)).toBe(1);
  expect(x.posts[0]!.embeds[0]!.description).toContain("**p-owner**\n🎯 3.0 hits a round");
  expect(seen.map((s) => [s.where, Boolean(s.recap.roundLog)])).toEqual([["remember", true], ["verdict", false]]);
  rr["p-owner"] = [rrUpdate("m-1", 21)];
  x.advance(MIN);
  await x.poller.poll(roster[OWNER]!, { sweep: false });
  expect(x.edits).toHaveLength(1);
  expect(x.edits[0]!.message.embeds[0]!.description).toContain("+21 RR");
  expect(lines(x.edits[0]!.message)).toBe(1);
  for (const message of [x.posts[0]!, x.edits[0]!.message]) expect(JSON.stringify(message.components)).toContain("rc:replay:m-1");
  expect(seen.at(-1)).toMatchObject({ where: "remember" });
  expect(seen.at(-1)!.recap.roundLog).toBeUndefined();
});
