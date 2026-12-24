import { expect, test } from "bun:test";
import type { Gemini } from "../src/gemini.ts";
import type { MatchRecap, RecapPlayer } from "../src/recap.ts";
import { appealLine, appealPrompt, cannedAppeal, englishLeak, lineOk, retrieveExamples, traits, cannedCaptions, cannedJudgement, DEFAULT_LINES, factSheet, grounded, setVerdictLines, verdictLines, captionPrompt, captions, judge, judgementLine, judgementPrompt, pickVerdict, rank } from "../src/verdict.ts";
import { JUDGEMENT_FILE, judgementMessage, keepVerdict, matchTogether, onlyPing, quotedLines, VERDICT_BUTTON, VERDICT_FILE, verdictMessage, withVerdictButtons } from "../src/verdictCommands.ts";
import { RECAP_BUTTON, recapMessage } from "../src/notify/recapMessage.ts";
import type { Person } from "../src/recapLookup.ts";
import type { Henrik } from "../src/henrik.ts";

const P = (puuid: string, teamId: string, acs: number, kast = 70, k = 10, d = 10): RecapPlayer => ({
  puuid, riotName: `${puuid}#1`, teamId, partyId: null, agentId: "x", tier: 0, kills: k, deaths: d, assists: 2, acs, hsPercent: 20, adr: 100, kast,
});
const recap: MatchRecap = {
  matchId: "m-1", mapId: "/m", queue: "unrated", startedAt: "2026-12-02T00:00:00.000Z", lengthMinutes: 30, completed: true, rounds: 20,
  teams: [{ teamId: "Blue", won: true, roundsWon: 13 }, { teamId: "Red", won: false, roundsWon: 7 }],
  players: [P("me", "Blue", 150), P("mate", "Blue", 280), P("mate2", "Blue", 150, 80), P("rando", "Blue", 90), P("rando2", "Blue", 300), P("enemy", "Red", 400)],
};
const nameOf = (p: RecapPlayer) => p.puuid;
const both = (p: { system: string; user: string }) => `${p.system}\n${p.user}`;

test("ranking: ACS, then KAST, then kills minus deaths", () => {
  expect(rank([P("a", "B", 150), P("b", "B", 150, 80), P("c", "B", 200), P("d", "B", 150, 80, 15, 5)]).map((p) => p.puuid)).toEqual(["c", "d", "b", "a"]);
});

test("the squad: known people on the caller's team; strangers and the enemy team don't count", () => {
  const v = pickVerdict(recap, ["me", "mate", "mate2", "enemy"], "both", "me")!;
  expect(v.pool).toBe("squad");
  expect(v.ranked.map((p) => p.puuid)).toEqual(["mate", "mate2", "me"]);
  expect([v.best?.puuid, v.worst?.puuid]).toEqual(["mate", "me"]);
});

test("fewer than two of the squad: the whole team is judged", () => {
  const v = pickVerdict(recap, ["me"], "both", "me")!;
  expect(v.pool).toBe("team");
  expect([v.best?.puuid, v.worst?.puuid]).toEqual(["rando2", "rando"]);
});

test("praise names only the best, blame only the worst; no anchor picks the team with most of the squad", () => {
  expect(pickVerdict(recap, ["me", "mate"], "praise", "me")).toMatchObject({ best: { puuid: "mate" }, worst: null });
  expect(pickVerdict(recap, ["me", "mate"], "blame", "me")).toMatchObject({ best: null, worst: { puuid: "me" } });
  expect(pickVerdict(recap, ["me", "mate", "enemy"], "both")?.teamId).toBe("Blue");
  expect(pickVerdict(recap, ["nobody"], "both")).toBeNull();
});

test("built-in lines fill in the name and numbers, and stay the same for a match", () => {
  const v = pickVerdict(recap, ["me", "mate"], "both", "me")!;
  const a = cannedCaptions(v, nameOf);
  expect(a.best).toContain("mate");
  expect(a.worst).toContain("me");
  expect(a.best).not.toContain("{");
  expect(cannedCaptions(v, nameOf)).toEqual(a);
});

test("Gemini's lines get the real names in; when it fails, the built-in lines are used", async () => {
  const v = pickVerdict(recap, ["me", "mate"], "both", "me")!;
  // Players go to Gemini by agent and numbers only, never by Riot ID.
  expect(both(captionPrompt(v, null, 0, "mvp"))).not.toMatch(/mate#1|me#1/);
  expect(both(captionPrompt(v, null, 0, "bottom"))).toContain("roast the squad's bottom frag");
  // One request per line, told apart by the system rules.
  const ok: Gemini = {
    json: async (_p: string, _s: unknown, o?: { system?: string }) =>
      o?.system?.includes("MVP") ? { line: "{name} diffed the lobby with 280 ACS" } : { line: "{name} was sightseeing: 150 ACS" },
  };
  expect(await captions(v, null, nameOf, ok)).toEqual({ best: "mate diffed the lobby with 280 ACS", worst: "me was sightseeing: 150 ACS" });
  const down: Gemini = { json: async () => { throw new Error("503"); } };
  expect(await captions(v, null, nameOf, down)).toEqual(cannedCaptions(v, nameOf));
  expect(await captions(v, null, nameOf, null)).toEqual(cannedCaptions(v, nameOf));
});

test("the message pings the MVP and bottom frag the bot knows, quotes their lines, and carries the card", () => {
  const v = pickVerdict(recap, ["me", "mate"], "both", "me")!;
  const m = verdictMessage(v, { best: "carried", worst: "whiffed" }, new Uint8Array([1]), { mate: "222" }, nameOf);
  expect(m.content).toBe("👑 **MVP** · <@222> (**mate**)\n> carried\n💀 **Bottom frag** · **me**\n> whiffed");
  expect(m.allowedMentions).toEqual({ users: ["222"] });
  expect(m.embeds[0]?.image?.url).toBe(`attachment://${VERDICT_FILE}`);
  expect(verdictMessage(v, {}, null, {}, nameOf).files).toBeUndefined();
});

// Blue, by ACS: rando2 300, mate 280, me 150 (KAST 70), mate2 150 (KAST 80), rando 90.
test("judging one player: top frag, mid or bottom frag on their team, with their place", () => {
  expect(judge(recap, "rando2", "blame")).toMatchObject({ standing: "top", place: 1, lobbyPlace: 2, culprit: { puuid: "rando" }, hero: null });
  expect(judge(recap, "me", "blame")).toMatchObject({ standing: "mid", place: 4, culprit: null });
  expect(judge(recap, "rando", "blame")).toMatchObject({ standing: "bottom", place: 5, culprit: null });
  expect(judge(recap, "rando", "praise")).toMatchObject({ standing: "bottom", hero: { puuid: "rando2" } });
  expect(judge(recap, "rando2", "praise")).toMatchObject({ standing: "top", hero: null });
  expect(judge(recap, "nobody", "praise")).toBeNull();
});

test("every scenario has its own built-in line: blame and praise, for top, mid and bottom", () => {
  const lines = (["blame", "praise"] as const).flatMap((mode) => ["rando2", "me", "rando"].map((who) => cannedJudgement(judge(recap, who, mode)!, nameOf)));
  expect(new Set(lines).size).toBe(6);
  for (const l of lines) expect(l).not.toMatch(/[{}]/);
  // Blaming the top frag points at the real culprit; praising the bottom frag credits the carry.
  expect(cannedJudgement(judge(recap, "rando2", "blame")!, nameOf)).toContain("rando");
  expect(cannedJudgement(judge(recap, "rando", "praise")!, nameOf)).toMatch(/rando2|believed|never gave up|crosshair/);
});

test("Gemini's judgement line gets the names in; failures fall back", async () => {
  const j = judge(recap, "rando2", "blame")!;
  expect(both(judgementPrompt(j, null))).toContain("Refuse to blame them, and point at {other}");
  expect(both(judgementPrompt(j, null))).toContain("{other} is their team's bottom frag");
  expect(both(judgementPrompt(j, null))).not.toContain("rando");
  const ok = { json: async () => ({ line: "{name} carried; ask {other} what happened" }) };
  expect(await judgementLine(j, null, nameOf, ok)).toBe("rando2 carried; ask rando what happened");
  const down = { json: async () => { throw new Error("503"); } };
  expect(await judgementLine(j, null, nameOf, down)).toBe(cannedJudgement(j, nameOf));
});

test("the judgement post pings the judged player when the bot knows them", () => {
  const j = judge(recap, "me", "blame")!;
  const m = judgementMessage(j, "perfectly mid", new Uint8Array([1]), { me: "111" }, nameOf);
  expect(m.content).toBe("😐 **Blame** · <@111> (**me**) · mid (#4 of 5)\n> perfectly mid");
  expect(m.allowedMentions).toEqual({ users: ["111"] });
  expect(m.embeds[0]?.image?.url).toBe(`attachment://${JUDGEMENT_FILE}`);
  expect(judgementMessage(judge(recap, "rando", "blame")!, "x", null, {}, nameOf).allowedMentions).toEqual({ users: [] });
});

test("the match played together: the newest one in both recent histories", async () => {
  const list = (ids: string[]) => ids.map((id) => ({ matchId: id, startedAt: "2026-12-02T00:00:00.000Z", queue: "unrated", completed: true, players: [] }) as unknown as MatchRecap);
  const history: Record<string, string[]> = { p1: ["m-5", "m-4", "m-3"], p2: ["m-9", "m-4", "m-3"], p3: ["m-8"] };
  const henrik: Henrik = {
    account: async () => null,
    newestMatch: async () => null,
    matches: async (_r, puuid) => list(history[puuid] ?? []),
    rrHistory: async () => [],
    match: async () => null,
  };
  const person = (puuid: string): Person => ({ discordUserId: puuid, discordUsername: puuid, riotName: null, puuid, linked: false, region: "ap" });
  const deps = { pd: null, henrik };
  expect(await matchTogether({ kind: "person", person: person("p1") }, { kind: "person", person: person("p2") }, deps)).toBe("m-4");
  expect(await matchTogether({ kind: "person", person: person("p1") }, { kind: "person", person: person("p3") }, deps)).toBeNull();
});

test("🎲 Another line (a new variant) gives a different one", () => {
  const j = judge(recap, "rando", "blame")!;
  expect(cannedJudgement(j, nameOf, 1)).not.toBe(cannedJudgement(j, nameOf, 0));
  const v = pickVerdict(recap, ["me", "mate"], "both", "me")!;
  expect(cannedCaptions(v, nameOf, 1)).not.toEqual(cannedCaptions(v, nameOf, 0));
});

test("the owner's lines file replaces any built-in lines, and the language goes to Gemini", () => {
  try {
    setVerdictLines({ language: "Klingon", slang: "Qapla'", judged: { blame: { bottom: ["{name} brought dishonour: {acs} ACS"] } }, praise: [], appeal: "nonsense" });
    const j = judge(recap, "rando", "blame")!;
    expect(cannedJudgement(j, nameOf)).toBe("rando brought dishonour: 90 ACS");
    // Missing or malformed parts keep the defaults.
    expect(verdictLines().praise).toEqual(DEFAULT_LINES.praise);
    expect(verdictLines().appeal).toEqual(DEFAULT_LINES.appeal);
    expect(verdictLines().judged.blame.mid).toEqual(DEFAULT_LINES.judged.blame.mid);
    expect(both(judgementPrompt(j, null))).toContain("in Klingon, the casual way Klingon-speaking VALORANT players talk (Qapla')");
    // The setting wins over the file's language.
    setVerdictLines({ language: "Klingon" }, "Elvish");
    expect(verdictLines().language).toBe("Elvish");
  } finally {
    setVerdictLines(null);
  }
  expect(verdictLines()).toEqual(DEFAULT_LINES);
});

test("the appeal: a defence for the blamed, an objection for the praised, with their name and numbers", () => {
  const defence = cannedAppeal({ mode: "blame", recap, player: recap.players[0]! }, nameOf);
  expect(defence.startsWith("⚖️")).toBe(true);
  expect(defence).not.toMatch(/[{}]/);
  const objection = cannedAppeal({ mode: "praise", recap, player: recap.players[1]! }, nameOf);
  expect(objection).toContain("mate");
});

test("verdict posts carry 🎲 Another line and ⚖️ Appeal with their key, and the header on top", () => {
  const key = keepVerdict({ kind: "judgement", j: judge(recap, "me", "blame")!, variant: 0, header: "h" });
  const m = withVerdictButtons({ content: "body", embeds: [], allowedMentions: { parse: [] } }, key, "Your latest match together");
  expect(m.content).toBe("-# Your latest match together\nbody");
  const ids = m.components![0]!.toJSON().components.map((c) => (c as { custom_id: string }).custom_id);
  expect(ids).toEqual([VERDICT_BUTTON.again + key, VERDICT_BUTTON.appeal + key, "drip:legend"]);
  expect(ids.every((id) => id.length <= 100)).toBe(true);
});

test("recaps carry 👑 Praise, 💀 Blame and 🧠 Coach me for their match", () => {
  const m = recapMessage({ recap, tracked: ["me"], rr: {}, names: null });
  const ids = m.components![0]!.toJSON().components.map((c) => (c as { custom_id: string }).custom_id);
  expect(ids).toEqual([RECAP_BUTTON.praise + "m-1", RECAP_BUTTON.blame + "m-1", RECAP_BUTTON.coach + "m-1", "drip:legend"]);
});

test("grounding: the facts hold the verdict, place and ladder; a line with a made-up number is dropped", async () => {
  const j = judge(recap, "me", "blame")!;
  const facts = factSheet(recap, j.target, null);
  expect(facts.text).toContain("#4 of 5 on their team (MID");
  expect(facts.text).toContain("their team won 13–7");
  expect(grounded("150 ACS, 10/10/2", facts.numbers)).toBe(true);
  expect(grounded("qaStaH 999 ACS", facts.numbers)).toBe(false);
  const madeUp = { json: async () => ({ line: "{name} qaStaH 999 ACS" }) };
  expect(await judgementLine(j, null, nameOf, madeUp)).toBe(cannedJudgement(j, nameOf));
});

test("{other} is always a real player: blame points at the team's bottom frag, praise at its top frag; never an English fallback", async () => {
  const mid = judge(recap, "me", "blame")!;
  expect(mid.other?.puuid).toBe("rando");
  expect(judge(recap, "me", "praise")!.other?.puuid).toBe("rando2");
  const g = { json: async () => ({ line: "{name} mid 150 ACS, {other} 90 ACS" }) };
  expect(await judgementLine(mid, null, nameOf, g)).toBe("me mid 150 ACS, rando 90 ACS");
});

test("the appeal hears the verdict it appeals, with the facts", async () => {
  let prompt = "";
  const g = { json: async (p: string) => ((prompt = p), { line: "⚖️ {name} 150 ACS" }) };
  expect(await appealLine({ mode: "blame", recap, player: recap.players[0]!, verdict: "perfectly mid" }, null, nameOf, g)).toBe("⚖️ me 150 ACS");
  expect(prompt).toContain('The verdict being appealed: "perfectly mid"');
  expect(prompt).toContain("#4 of 5 on their team (MID");
  expect(quotedLines("😐 **Blame** · x\n> perfectly mid\n> and \\*more\\*")).toBe("perfectly mid / and *more*");
});

test("retrieval: examples are picked by kind and verdict, best-matching the player's traits first", () => {
  try {
    setVerdictLines({
      examples: [
        { kind: "blame", standing: "bottom", tags: ["lowHS"], text: "A: low HS roast" },
        { kind: "blame", standing: "bottom", tags: ["firstDeaths"], text: "B: first-death roast" },
        { kind: "blame", standing: "mid", text: "C: mid tease" },
        { kind: "praise", standing: "top", text: "D: hype" },
        { kind: "nonsense", text: "dropped" },
      ],
    });
    expect(verdictLines().examples).toHaveLength(4);
    expect(retrieveExamples("blame", "bottom", ["firstDeaths"], 2)).toEqual(["B: first-death roast", "A: low HS roast"]);
    expect(retrieveExamples("blame", "mid", [], 3)).toEqual(["C: mid tease"]);
    expect(retrieveExamples("praise", "bottom", [], 3)).toEqual([]);
    // They go into the prompt as tone examples, with their numbers off limits.
    const j = judge(recap, "rando", "blame")!;
    expect(judgementPrompt(j, null).user).toContain("Examples of the tone");
  } finally {
    setVerdictLines(null);
  }
});

test("traits read the numbers: low HS, many first deaths, deaths over kills, the result", () => {
  const p: RecapPlayer = { ...recap.players[0]!, hsPercent: 8, firstDeaths: 4, kills: 3, deaths: 12 };
  expect(traits(recap, p)).toEqual(expect.arrayContaining(["lowHS", "firstDeaths", "manyDeaths", "won"]));
});

test("the language rule comes first (system) and last (the end of the message), and English slips are caught", () => {
  try {
    setVerdictLines({ language: "Klingon" });
    const j = judge(recap, "me", "blame")!;
    const pr = judgementPrompt(j, null);
    expect(pr.system).toContain("The whole text in Klingon");
    expect(pr.user.trim().endsWith("Hab SoSlI' Quch!")).toBe(false);
    expect(pr.user.split("\n").at(-1)).toContain("Remember: Write in Klingon");
    expect(englishLeak("the rest of the team qaStaH nuq")).toEqual(["the", "rest", "of", "the"]);
    expect(englishLeak("qaStaH team, top frag 150 ACS")).toEqual([]);
    // Short words other languages share or borrow (an, so, than, like) aren't flagged.
    expect(englishLeak("jIH an so like than Qapla'")).toEqual([]);
    expect(lineOk("ha ".repeat(300), new Set())).toBe(false);
    expect(lineOk("qaStaH team 150 ACS", factSheet(recap, j.target, null).numbers)).toBe(true);
    expect(lineOk("the rest of the team 150 ACS", factSheet(recap, j.target, null).numbers)).toBe(false);
  } finally {
    setVerdictLines(null);
  }
  expect(englishLeak("the rest of the team")).toEqual([]);
});

test("a line that fails the checks is asked for once more, then falls back", async () => {
  try {
    setVerdictLines({ language: "Klingon" });
    const j = judge(recap, "me", "blame")!;
    const answers = [{ line: "the rest of the team 150 ACS" }, { line: "{name} 150 ACS Qapla'" }];
    let calls = 0;
    const g = { json: async (_p: string, _s: unknown, o?: { system?: string }) => (calls++, expect(o?.system).toContain("Klingon"), answers.shift()) };
    expect(await judgementLine(j, null, nameOf, g)).toBe("me 150 ACS Qapla'");
    expect(calls).toBe(2);
    const bad = { json: async () => ({ line: "the 999" }) };
    expect(await judgementLine(j, null, nameOf, bad)).toBe(cannedJudgement(j, nameOf));
  } finally {
    setVerdictLines(null);
  }
  expect(both(appealPrompt({ mode: "blame", recap, player: recap.players[0]! }, null))).toContain("Start with ⚖️");
});

test("the facts name the signature and ultimate, the money, damage taken and where hits land; KAST is gone", () => {
  const p: RecapPlayer = { ...recap.players[0]!, damageTaken: 141, bodyPercent: 78, legPercent: 2, afkRounds: 1, abilities: { grenade: 1, ability1: 2, ability2: 22, ultimate: 2 }, economy: { avgSpent: 2491, pistol: "Ghost", eco: "Classic", buy: "Vandal" } };
  const r = { ...recap, players: [p, ...recap.players.slice(1)] };
  const names = { maps: {}, agents: {}, ranks: {}, abilities: { x: { ability2: "ZERO/point", ultimate: "NULL/cmd" } } };
  const facts = factSheet(r, p, names).text;
  expect(facts).toContain("damage per round dealt 100 and taken 141");
  expect(facts).toContain("hits on head/body/legs 20%/78%/2%");
  expect(facts).toContain("AFK rounds 1");
  expect(facts).toContain("ZERO/point: used 22 times in 20 rounds. NULL/cmd: used 2 times in 20 rounds.");
  expect(facts).toContain("spent 2491 credits per round on average; most-held gun on pistol rounds Ghost, on eco rounds Classic, on buy rounds Vandal");
  expect(facts).toContain("Damage taken is mostly deaths");
  expect(facts).not.toContain("KAST");
  expect(traits(r, { ...p, abilities: { ...p.abilities!, ultimate: 0 } })).toEqual(expect.arrayContaining(["afk", "noUlt"]));
});

test("a squad's verdict says what nobody on the team could do, when it's true", () => {
  const agents = { a: "Jett", b: "Raze", c: "Sova", d: "Killjoy", e: "Reyna" };
  const names = { maps: {}, ranks: {}, agents };
  const team = { ...recap, players: Object.keys(agents).map((id, i) => ({ ...P(id, "Blue", 100 + i), agentId: id })) };
  const say = (r: MatchRecap) => verdictMessage(pickVerdict(r, ["a", "b"], "both")!, {}, null, {}, nameOf, names).content;
  expect(say(team)).toContain("Nobody on this team had a long smoke.");
  expect(say({ ...team, players: team.players.slice(0, 4) })).not.toContain("Nobody on this team");
});

test("an automatic verdict names everyone but pings only who agreed to it", () => {
  const v = pickVerdict(recap, ["me", "mate"], "both", "me")!;
  const post = verdictMessage(v, {}, null, { me: "1", mate: "2" }, nameOf);
  expect(post.allowedMentions).toEqual({ users: ["2", "1"] });
  expect(onlyPing(post.allowedMentions, ["1", "9"])).toEqual({ users: ["1"] });
  expect(onlyPing(post.allowedMentions, [])).toEqual({ users: [] });
  expect(post.content).toContain("<@2>");
});
