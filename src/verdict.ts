// Praise and blame: after a match, the squad's best player (MVP) and worst (bottom frag), pinged,
// with a one-liner each. The squad is the people the bot knows who played the match on the same
// team (narrowed to a voice channel by the caller); with fewer than two of them, the whole team.
// Ranked by the game's Performance Score when everyone ranked has one, else by ACS; then KAST (as a
// tie-break only), then kills minus deaths. Pure apart from the optional Gemini call.

import type { CatalogNames } from "./catalog.ts";
import { type Gemini, GeminiAnswerError } from "./gemini.ts";
import { KIT_RULE, kitFacts } from "./kits.ts";
import { log } from "./log.ts";
import type { MatchRecap, RecapPlayer } from "./recap.ts";
import { roleFact, roleOf } from "./roles.ts";

export type VerdictMode = "praise" | "blame" | "both";

export interface Verdict {
  mode: VerdictMode;
  recap: MatchRecap;
  teamId: string;
  /** "squad": among the people the bot knows; "team": the whole team, too few of them played. */
  pool: "squad" | "team";
  /** Ranked best first. */
  ranked: RecapPlayer[];
  /** What they were ranked by. */
  metric: Metric;
  best: RecapPlayer | null;
  worst: RecapPlayer | null;
}

/** ACS underrates Controllers, Initiators and Sentinels, so the game's own score wins where it's complete. */
export type Metric = "perf" | "acs";
export const metricFor = (players: RecapPlayer[]): Metric => (players.length > 0 && players.every((p) => p.perf != null) ? "perf" : "acs");
export const METRIC_NAME: Record<Metric, string> = { perf: "Performance Score", acs: "ACS" };
export const metricValue = (p: RecapPlayer, metric: Metric): number | null => (metric === "perf" ? (p.perf ?? null) : p.acs);

/**
 * What first, middle and last place are called. By Performance Score, last can have the most kills on
 * the team, so calling them the bottom frag would be false.
 */
export const PLACE_NAME: Record<Metric, Record<Standing, string>> = {
  perf: { top: "top score", mid: "mid", bottom: "bottom score" },
  acs: { top: "top frag", mid: "mid", bottom: "bottom frag" },
};

/** Best first: Performance Score or ACS, then KAST, then kills minus deaths; players without stats last. */
export function rank(players: RecapPlayer[], metric: Metric = metricFor(players)): RecapPlayer[] {
  const score = (p: RecapPlayer) => [metricValue(p, metric) ?? -1, p.kast ?? -1, (p.kills ?? 0) - (p.deaths ?? 0)];
  return [...players].sort((a, b) => {
    const [x, y] = [score(a), score(b)];
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return (y[i] as number) - (x[i] as number);
    return 0;
  });
}

/**
 * The verdict for a match. `squad`: PUUIDs of the people to judge among (the bot's known people,
 * maybe narrowed to a voice channel). `anchor`: whose team it is (the caller), when there is one;
 * otherwise the team with the most squad members. Null when there's nobody to judge.
 */
export function pickVerdict(recap: MatchRecap, squad: string[], mode: VerdictMode, anchor: string | null = null): Verdict | null {
  const inMatch = recap.players.filter((p) => squad.includes(p.puuid));
  const byTeam = new Map<string, RecapPlayer[]>();
  for (const p of inMatch) byTeam.set(p.teamId, [...(byTeam.get(p.teamId) ?? []), p]);
  const anchorTeam = anchor ? recap.players.find((p) => p.puuid === anchor)?.teamId : undefined;
  const teamId = anchorTeam ?? [...byTeam.entries()].sort((a, b) => b[1].length - a[1].length)[0]?.[0];
  if (!teamId) return null;
  const mates = byTeam.get(teamId) ?? [];
  const pool = mates.length >= 2 ? "squad" : "team";
  const team = recap.players.filter((p) => p.teamId === teamId);
  const judged = pool === "squad" ? mates : team;
  const metric = metricFor(team); // the whole team, as in the fact sheet: one match, one measure
  const ranked = rank(judged, metric);
  if (ranked.length === 0) return null;
  const best = ranked[0] ?? null;
  const worst = ranked.length > 1 ? (ranked[ranked.length - 1] ?? null) : null;
  return { mode, recap, teamId, pool, ranked, metric, best: mode === "blame" ? null : best, worst: mode === "praise" ? null : worst };
}

export interface Captions {
  best?: string;
  worst?: string;
}

// The lines: built-in English ones, which config/verdict-lines.json can replace (any of them), and
// the language Gemini writes in (VERDICT_LANGUAGE). Both are the owner's, kept out of the repo.

export interface VerdictLines {
  /** The language Gemini writes the lines in, e.g. "English". */
  language: string;
  /** A hint for Gemini on how players talk in that language: slang, game words. */
  slang?: string;
  praise: string[];
  blame: string[];
  judged: Record<"praise" | "blame", Record<Standing, string[]>>;
  appeal: Record<"praise" | "blame", string[]>;
  /** Example lines Gemini is shown for tone (retrieved per request by kind, verdict and the player's traits). */
  examples?: LineExample[];
}

/** One example for the retrieval: what it's for, the verdict it fits, and the traits it plays on. */
export interface LineExample {
  kind: ExampleKind;
  standing?: Standing;
  tags?: string[];
  text: string;
}

export type ExampleKind = "mvp" | "bottom" | "blame" | "praise" | "appeal-blame" | "appeal-praise";

export const DEFAULT_LINES: VerdictLines = {
  language: "English",
  praise: [
    "{name} put the whole team on their back: {acs} ACS. Someone check their PC.",
    "{name} was playing a different game: {kda}, {acs} ACS. Diff.",
    "Certified carry: {name}. The rest of you owe them a drink.",
    "{name} hit {acs} ACS and still had to call the rotate. Legend.",
    "Main character energy from {name}: {kda}.",
  ],
  blame: [
    "{name} finished {kda} and last. Someone had to.",
    "{name}: {acs} ACS. The scoreboard would like a word.",
    "Last-place check: {name}. Warming up in the range is free, by the way.",
    "{name} went {kda} and still asked for the Op.",
    "Moment of silence for {name}: {kda}, and still last.",
  ],
  judged: {
    blame: {
      bottom: [
        "Guilty as charged: {name} came last with {acs} ACS, {kda}. No further questions.",
        "{name} went {kda} and still came last. Take a moment.",
        "{name}, {acs} ACS. The scoreboard would like a word.",
      ],
      mid: [
        "{name} wasn't the problem. Wasn't the solution either: {acs} ACS, perfectly mid.",
        "Can't fully blame {name}: #{place} of {of}, {kda}. Confidently average.",
        "{name} hid in the middle of the scoreboard ({acs} ACS) and hoped nobody would notice.",
      ],
      top: [
        "Objection! {name} came first with {acs} ACS. The real culprit is {other}.",
        "You can't blame {name}: {kda}, #1 on the team. Look at {other} instead.",
        "{name} carried with {acs} ACS. Blame denied; {other} has some explaining to do.",
      ],
    },
    praise: {
      top: [
        "{name} put the team on their back: {acs} ACS, #1 on the team. Diff.",
        "All hail {name}: {kda}, first on the team. The rest were spectators.",
        "{name} was playing a different game: {acs} ACS.",
      ],
      mid: [
        "{name} showed up and did their job: {acs} ACS, #{place} of {of}. Not legendary, but solid.",
        "A respectable {kda} from {name}. Their mum would be proud. Probably.",
        "{name}: middle of the pack, {acs} ACS. Participation trophy, polished.",
      ],
      bottom: [
        "We looked for something to praise about {name}. {kda}. Nice crosshair colour, presumably.",
        "{name} came last ({acs} ACS), but they believed. The carry was {other}'s.",
        "Praise for {name}: they never gave up. The scoreboard did ({acs} ACS).",
      ],
    },
  },
  appeal: {
    blame: [
      "⚖️ Counsel for {name} appeals: 200 ping, a dead mouse battery, and teammates who never traded. The court adjourns.",
      "⚖️ {name} appeals: \"I was testing a new crosshair.\" Noted, but {kda} stays on the record.",
      "⚖️ The defence for {name}: losses are the team's fault, wins are {name}'s. The court reconsiders… and upholds the verdict.",
    ],
    praise: [
      "⚖️ The haters object: {name} just got lucky. Overruled; {acs} ACS doesn't lie.",
      "⚖️ Someone sued {name} for \"carrying too hard\". The court finds them not guilty: {kda}.",
      "⚖️ Objection to praising {name}: denied. Carry a little less next time so the team has something to do.",
    ],
  },
};

let lines: VerdictLines = DEFAULT_LINES;

/** The lines in use. */
export function verdictLines(): VerdictLines {
  return lines;
}

/** Replace any of the built-in lines and the language; what's missing or malformed keeps the default. */
export function setVerdictLines(over: unknown, language?: string): VerdictLines {
  const o = (typeof over === "object" && over !== null ? over : {}) as Record<string, unknown>;
  const list = (v: unknown, d: string[]) => (Array.isArray(v) && v.length > 0 && v.every((x) => typeof x === "string" && x.trim()) ? (v as string[]) : d);
  const byStanding = (v: unknown, d: Record<Standing, string[]>) => {
    const r = (typeof v === "object" && v !== null ? v : {}) as Record<string, unknown>;
    return { top: list(r.top, d.top), mid: list(r.mid, d.mid), bottom: list(r.bottom, d.bottom) };
  };
  const judged = (typeof o.judged === "object" && o.judged !== null ? o.judged : {}) as Record<string, unknown>;
  const appeal = (typeof o.appeal === "object" && o.appeal !== null ? o.appeal : {}) as Record<string, unknown>;
  const d = DEFAULT_LINES;
  lines = {
    language: language?.trim() || (typeof o.language === "string" && o.language.trim() ? o.language.trim() : d.language),
    ...(typeof o.slang === "string" && o.slang.trim() ? { slang: o.slang.trim() } : {}),
    praise: list(o.praise, d.praise),
    blame: list(o.blame, d.blame),
    judged: { blame: byStanding(judged.blame, d.judged.blame), praise: byStanding(judged.praise, d.judged.praise) },
    appeal: { blame: list(appeal.blame, d.appeal.blame), praise: list(appeal.praise, d.appeal.praise) },
    ...exampleList(o.examples),
  };
  return lines;
}

function exampleList(raw: unknown): { examples?: LineExample[] } {
  const examples = (Array.isArray(raw) ? raw : []).flatMap((e): LineExample[] => {
      const x = (typeof e === "object" && e !== null ? e : {}) as Record<string, unknown>;
      const kinds: ExampleKind[] = ["mvp", "bottom", "blame", "praise", "appeal-blame", "appeal-praise"];
      if (!kinds.includes(x.kind as ExampleKind) || typeof x.text !== "string" || !x.text.trim()) return [];
      const standing = ["top", "mid", "bottom"].includes(x.standing as string) ? (x.standing as Standing) : undefined;
      const tags = Array.isArray(x.tags) ? x.tags.filter((t): t is string => typeof t === "string") : [];
      return [{ kind: x.kind as ExampleKind, ...(standing ? { standing } : {}), tags, text: x.text.trim() }];
    });
  return examples.length ? { examples } : {};
}

/** How Gemini is told which language to write in. */
function languageRule(): string {
  const l = lines;
  if (l.language.toLowerCase() === "english") return "in English, casual gamer talk";
  return `in ${l.language}, the casual way ${l.language}-speaking VALORANT players talk${l.slang ? ` (${l.slang})` : ""}; English game words like ACS, top frag or carry are fine`;
}

/**
 * "{acs} ACS" in a line is why someone is first or last, so it's the number they were ranked by. The
 * owner's own lines, in any language, get it too.
 */
const rated = (template: string, p: RecapPlayer, metric: Metric) =>
  metric === "perf" ? template.replaceAll("{acs} ACS", `${p.perf ?? "?"} ${METRIC_NAME.perf}`) : template;

function fill(raw: string, p: RecapPlayer, name: string, metric: Metric): string {
  const template = rated(raw, p, metric);
  const kda = p.kills === null ? "no stats" : `${p.kills}/${p.deaths}/${p.assists}`;
  return template.replace("{name}", name).replace("{acs}", String(p.acs ?? "?")).replace("{kda}", kda).replace("{adr}", String(p.adr ?? "?"));
}

/** Built-in one-liners, picked by the match ID (plus `variant`, for another line) so a match always gets the same ones. */
export function cannedCaptions(v: Verdict, nameOf: (p: RecapPlayer) => string, variant = 0): Captions {
  let h = variant;
  for (const c of v.recap.matchId) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  h = (h + variant) >>> 0;
  return {
    best: v.best ? fill(lines.praise[h % lines.praise.length] as string, v.best, nameOf(v.best), v.metric) : undefined,
    worst: v.worst ? fill(lines.blame[(h >>> 3) % lines.blame.length] as string, v.worst, nameOf(v.worst), v.metric) : undefined,
  };
}

// ---------- grounding: the facts Gemini may use ----------

/** The player's abilities (what each is and how often it was cast) and money, as fact lines. */
export function playerExtras(p: RecapPlayer, names: CatalogNames | null, rounds: number): string[] {
  const out: string[] = [];
  const known = kitFacts(p, names, rounds);
  const ab = names?.abilities?.[p.agentId];
  if (known.length > 0) out.push(`Abilities: ${known.join(" ")}`);
  else if (p.abilities) {
    const sig = ab?.ability2 ?? "signature ability";
    const ult = ab?.ultimate ?? "ultimate";
    out.push(`Abilities used: ${sig} (their signature) ${p.abilities.ability2} times, ${ult} (their ultimate) ${p.abilities.ultimate} times.`);
  }
  const e = p.economy;
  if (e) {
    const gun = (w: string | null) => (w ? (names?.weapons?.[w] ?? w) : "nothing recorded");
    const buy = e.buy ? gun(e.buy) : (e.buyGuns ?? 0) > 1 ? `no favourite: a different gun almost every buy round (${e.buyGuns} guns)` : "nothing recorded";
    out.push(
      `Money: ${e.avgSpent !== null ? `spent ${e.avgSpent} credits per round on average` : "spend unknown"}${e.avgLoadout != null ? `, carried a loadout worth ${e.avgLoadout} on average (spent can be higher: guns bought for teammates)` : ""}; most-held gun on pistol rounds ${gun(e.pistol)}, on eco rounds ${gun(e.eco)}, on buy rounds ${buy}.`,
    );
  }
  return out;
}

const standingText = (s: Standing, m: Metric) => (s === "mid" ? `MID (neither ${PLACE_NAME[m].top} nor ${PLACE_NAME[m].bottom})` : PLACE_NAME[m][s].toUpperCase());
/** Game words that may stay in English whatever the language. */
const GAME_WORDS = "ACS, Performance Score, K/D/A, ADR, HS, top frag, bot frag, carry, feed, clutch, ace, entry, eco, pistol, buy, diff, rank, ult, and the agent, ability and weapon names";

/**
 * Everything true about one player in one match, as Gemini's only source: the match and score, their
 * numbers, their place on the team and in the lobby, and their team's ladder (by agent; no names).
 * `numbers` is every number in it, for the grounding check.
 */
export function factSheet(recap: MatchRecap, player: RecapPlayer, names: CatalogNames | null): { text: string; numbers: Set<string> } {
  const agent = (p: RecapPlayer) => names?.agents[p.agentId] ?? "unknown agent";
  const map = recap.mapName ?? names?.maps[recap.mapId] ?? names?.maps[recap.mapId.toLowerCase()] ?? "unknown map";
  const mine = recap.teams.find((t) => t.teamId === player.teamId);
  const theirs = recap.teams.find((t) => t.teamId !== player.teamId);
  const team = recap.players.filter((p) => p.teamId === player.teamId);
  const judged = team.length >= 3 ? team : recap.players;
  const metric = metricFor(judged);
  const by = METRIC_NAME[metric];
  const ladder = rank(judged, metric);
  const place = ladder.findIndex((p) => p.puuid === player.puuid) + 1;
  const lobbyMetric = metricFor(recap.players);
  const lobbyPlace = rank(recap.players, lobbyMetric).findIndex((p) => p.puuid === player.puuid) + 1;
  const standing: Standing = place === 1 ? "top" : place === ladder.length ? "bottom" : "mid";
  const avg = (f: (p: RecapPlayer) => number | null | undefined) => {
    const v = ladder.map(f).filter((x): x is number => typeof x === "number");
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  };
  const n = (x: number | null | undefined, suffix = "") => (x === null || x === undefined ? "n/a" : `${x}${suffix}`);
  const result = mine && theirs ? `${mine.won ? "won" : theirs.won ? "lost" : "drew"} ${mine.roundsWon}–${theirs.roundsWon}` : "unknown result";
  const scored = (p: RecapPlayer) => (metric === "perf" ? ` Performance Score ${n(p.perf)}` : "");
  const abilities = kitFacts(player, names, recap.rounds);
  const text = [
    `Match: ${map}, ${recap.queue || "custom"}, ${recap.rounds} rounds, ${recap.lengthMinutes} min; their team ${result}.`,
    `The player ({name}): ${agent(player)}, K/D/A ${n(player.kills)}/${n(player.deaths)}/${n(player.assists)}, ACS ${n(player.acs)},${player.perf != null ? ` Performance Score ${player.perf} (the game's own score, 0 to 500),` : ""} damage per round dealt ${n(player.adr)} and taken ${n(player.damageTaken)}, hits on head/body/legs ${n(player.hsPercent, "%")}/${n(player.bodyPercent, "%")}/${n(player.legPercent, "%")}, first kills ${n(player.firstKills)}, first deaths ${n(player.firstDeaths)}, 4Ks ${n(player.fourKs)}, aces ${n(player.aces)}, plants ${n(player.plants)}, defuses ${n(player.defuses)}, AFK rounds ${n(player.afkRounds)}.`,
    roleFact(player, names),
    ...playerExtras(player, names, recap.rounds),
    abilities.length ? "(What an ability does, its seconds and uses are background: don't quote those numbers, only how often it was used.)" : null,
    `Their place by ${by}: #${place} of ${ladder.length} on their team (${standingText(standing, metric)}), #${lobbyPlace} of ${recap.players.length} in the lobby${lobbyMetric === metric ? "" : ` by ${METRIC_NAME[lobbyMetric]}`}.`,
    `Their team, by ${by}: ${ladder.map((p, i) => `#${i + 1} ${agent(p)}${roleOf(p, names) ? ` (${roleOf(p, names)})` : ""}${p.puuid === player.puuid ? " (this player)" : ""}${scored(p)} ${n(p.acs)} ACS ${n(p.kills)}/${n(p.deaths)}/${n(p.assists)}`).join("; ")}.`,
    "(Damage taken is mostly deaths: at most about 150 per death, so compare dealt with taken rather than reading taken alone.)",
    `Team averages: ACS ${n(avg((p) => p.acs))}, damage per round dealt ${n(avg((p) => p.adr))} and taken ${n(avg((p) => p.damageTaken))}, headshots ${n(avg((p) => p.hsPercent), "%")}.`,
  ]
    .filter((x) => x !== null)
    .join("\n");
  // An ability's seconds and uses aren't this player's numbers: a line quoting them made something up.
  const quotable = abilities.reduce((t, line) => t.replace(line, line.replace(/^.*; used/, "used")), text);
  return { text, numbers: new Set(quotable.match(/\d+/g) ?? []) };
}

/** Every number in a line is one from the facts (small counts up to 5 are always fine); otherwise it was made up. */
export function grounded(line: string, numbers: Set<string>): boolean {
  return (line.match(/\d+/g) ?? []).every((x) => numbers.has(x) || Number(x) <= 5);
}

// ---------- prompts: system rules, retrieved context, checked answers ----------

/**
 * A prompt in two parts: who to be and the rules (Gemini's system instruction), and this request's
 * context: the facts, the retrieved examples and the task, ending on the language rule again, so a
 * long context can't make the model drift into English.
 */
export interface Prompt {
  system: string;
  user: string;
}

function languageLine(): string {
  return lines.language.toLowerCase() === "english"
    ? "Write in English, casual gamer talk."
    : `Write ${languageRule()}. The whole text in ${lines.language}: no English words or phrases except these game words: ${GAME_WORDS}.`;
}

function systemRules(task: string): string {
  return [
    "You are the hype-and-roast bot of a group of friends who play VALORANT together.",
    task,
    "Use ONLY the facts in the message. Never invent numbers, events, positions or roles (their role is given), and never contradict the verdict: if they were MID, don't call them first or last; call nobody top or bottom frag unless the facts do; if their team lost, don't say it won.",
    KIT_RULE,
    "Judge them by their role's job: opening duels for a Duelist, helping teammates for a Controller or an Initiator, staying alive for a Sentinel.",
    languageLine(),
    "Be genuinely funny: meme humour, exaggeration, comparisons and wordplay, the way friends who speak that language joke with each other. Quote real numbers to land the joke.",
    "Good-natured: never mention appearance, identity, nationality or anything outside the game; no slurs, no swearing at the player.",
  ].join("\n");
}

function userMessage(sections: (string | null)[]): string {
  return [...sections.filter((x): x is string => Boolean(x)), `Remember: ${languageLine()}`].join("\n\n");
}

/** What a player's numbers say about them, as tags for retrieving examples that fit. */
export function traits(recap: MatchRecap, p: RecapPlayer): string[] {
  const team = recap.players.filter((x) => x.teamId === p.teamId);
  const avg = (f: (x: RecapPlayer) => number | null | undefined) => {
    const v = team.map(f).filter((x): x is number => typeof x === "number");
    return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
  };
  const hsAvg = avg((x) => x.hsPercent);
  const t: string[] = [];
  if (p.hsPercent !== null && (p.hsPercent < 12 || (hsAvg !== null && p.hsPercent < hsAvg - 6))) t.push("lowHS");
  if (p.hsPercent !== null && p.hsPercent >= 30) t.push("highHS");
  if ((p.firstDeaths ?? 0) >= 3) t.push("firstDeaths");
  if ((p.firstKills ?? 0) >= 3) t.push("entry");
  const takenAvg = avg((x) => x.damageTaken);
  if (p.damageTaken != null && takenAvg !== null && p.damageTaken >= takenAvg + 25) t.push("sponge");
  if ((p.legPercent ?? 0) >= 15) t.push("legs");
  if ((p.bodyPercent ?? 0) >= 85) t.push("bodyShots");
  if (p.abilities && p.abilities.ultimate === 0) t.push("noUlt");
  if ((p.afkRounds ?? 0) > 0) t.push("afk");
  if (p.deaths !== null && p.kills !== null && p.deaths >= p.kills + 5) t.push("manyDeaths");
  if (p.assists !== null && p.assists >= 10) t.push("assists");
  if ((p.aces ?? 0) > 0) t.push("ace");
  if ((p.fourKs ?? 0) > 0) t.push("4k");
  const mine = recap.teams.find((x) => x.teamId === p.teamId);
  if (mine) t.push(mine.won ? "won" : "lost");
  return t;
}

/** Up to `k` examples for this kind and verdict, best-matching the traits first; `variant` rotates ties. */
export function retrieveExamples(kind: ExampleKind, standing: Standing | null, tags: string[], k = 3, variant = 0): string[] {
  const pool = (lines.examples ?? []).filter((e) => e.kind === kind && (!e.standing || !standing || e.standing === standing));
  const scored = pool.map((e, i) => ({ e, score: (e.standing && e.standing === standing ? 2 : 0) + (e.tags ?? []).filter((t) => tags.includes(t)).length, i }));
  scored.sort((a, b) => b.score - a.score || ((a.i + variant) % pool.length) - ((b.i + variant) % pool.length));
  return scored.slice(0, k).map((x) => x.e.text);
}

function examplesSection(examples: string[]): string | null {
  return examples.length ? `Examples of the tone (style only: never copy them, and never use their numbers):\n${examples.map((e) => `- ${e}`).join("\n")}` : null;
}

/** Common English words that mean a line slipped out of the chosen language. */
// Only words unlikely to be words of another Latin-script language written without accents, or borrowed by it:
// short ones like "an", "on", "so", "than" or "like" would flag good lines.
const ENGLISH = new Set("the rest of and with but not is are was were his her their they this that for just very you she too what who why how when because still even only really been then into from all some any every much more most less".split(" "));

/** English words in a line that should be in another language (none for English). */
export function englishLeak(text: string): string[] {
  if (lines.language.toLowerCase() === "english") return [];
  return (text.toLowerCase().match(/[a-z']+/g) ?? []).filter((w) => ENGLISH.has(w));
}

/** Longer than this, a line has run away (models sometimes loop: "ha ha ha…"). */
export const MAX_LINE = 420;

/** A line passes when it isn't empty or runaway, its numbers are all in the facts, and it stays in the language. */
export function lineOk(text: unknown, numbers: Set<string>): text is string {
  return typeof text === "string" && text.trim().length > 0 && text.length <= MAX_LINE && grounded(text, numbers) && englishLeak(text).length === 0;
}

/** Ask, check, and ask once more if the answer fails the checks; null when both fail. */
async function askChecked<T>(gemini: Gemini, prompt: Prompt, schema: unknown, what: string, accept: (answer: unknown) => T | null): Promise<T | null> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    let answer: unknown;
    try {
      // The cap stops a runaway answer early; a cut-off one isn't valid JSON, and counts as a failed attempt.
      answer = await gemini.json(prompt.user, schema, { temperature: 1, what, system: prompt.system, maxOutputTokens: 1024 });
    } catch (err) {
      // An answer that came back unusable (blocked, cut off, not JSON) is a failed attempt; no answer at all isn't.
      if (!(err instanceof GeminiAnswerError)) throw err;
      log.info("Gemini's answer couldn't be used", { what, attempt, reason: err.message });
      continue;
    }
    const ok = accept(answer);
    if (ok) return ok;
    log.info("Gemini's answer failed the checks (made-up number, wrong language, or runaway)", { what, attempt });
  }
  return null;
}

/** The prompt for the squad's MVP or bottom frag line: one player per request (both in one answer ran away). */
export function captionPrompt(v: Verdict, names: CatalogNames | null, variant = 0, which: "mvp" | "bottom" = "mvp"): Prompt {
  const p = which === "mvp" ? v.best : v.worst;
  const among = v.pool === "squad" ? `of the ${v.ranked.length} friends in the squad` : "of their team";
  const task =
    which === "mvp"
      ? `After a match, hype the squad's MVP: the best by ${METRIC_NAME[v.metric]} ${among}. Over-the-top hype.`
      : `After a match, roast the squad's ${PLACE_NAME[v.metric].bottom}: the worst by ${METRIC_NAME[v.metric]} ${among}. A playful roast.`;
  return {
    system: systemRules(`${task} Two or three sentences, at most 260 characters, quoting at least two of their numbers; write about them in the third person as {name} (the literal placeholder, kept as is).`),
    user: userMessage([p ? `Facts:\n${factSheet(v.recap, p, names).text}` : null, examplesSection(p ? retrieveExamples(which, null, traits(v.recap, p), 3, variant) : [])]),
  };
}

/** MVP and bottom-frag lines from Gemini (one request each, in parallel) when they pass the checks, else the built-in ones. */
export async function captions(v: Verdict, names: CatalogNames | null, nameOf: (p: RecapPlayer) => string, gemini: Gemini | null, variant = 0): Promise<Captions> {
  const canned = cannedCaptions(v, nameOf, variant);
  if (!gemini) return canned;
  const one = async (which: "mvp" | "bottom", p: RecapPlayer | null): Promise<string | undefined> => {
    if (!p) return undefined;
    const numbers = factSheet(v.recap, p, names).numbers;
    try {
      const line = await askChecked(gemini, captionPrompt(v, names, variant, which), { type: "OBJECT", properties: { line: { type: "STRING" } }, required: ["line"] }, `verdict ${which}`, (a) => {
        const text = (a as { line?: unknown }).line;
        return lineOk(text, numbers) ? text : null;
      });
      return line ? line.trim().replaceAll("{name}", nameOf(p)) : undefined;
    } catch (err) {
      log.warn("verdict line from Gemini failed; using a built-in one", { which, error: err });
      return undefined;
    }
  };
  const [best, worst] = await Promise.all([one("mvp", v.best), one("bottom", v.worst)]);
  return { best: best ?? canned.best, worst: worst ?? canned.worst };
}

// ---------- judging one player: /blame player, /praise player ----------

export type Standing = "top" | "mid" | "bottom";

export interface Judgement {
  mode: "praise" | "blame";
  recap: MatchRecap;
  target: RecapPlayer;
  /** Who they're ranked against: their team (best first), or the whole lobby in modes without teams. */
  ranked: RecapPlayer[];
  /** What they were ranked by. */
  metric: Metric;
  /** 1-based place in `ranked`, and in the whole lobby. */
  place: number;
  lobbyPlace: number;
  standing: Standing;
  /** Blame on a top frag points here instead: their team's bottom frag. */
  culprit: RecapPlayer | null;
  /** Praise on a bottom frag points here instead: their team's top frag. */
  hero: RecapPlayer | null;
  /** Who {other} is in a line: for blame, the team's bottom frag; for praise, its top frag (never the target). */
  other: RecapPlayer | null;
}

/** Where `puuid` placed in that match: top frag, bottom frag, or mid, within their team. */
export function judge(recap: MatchRecap, puuid: string, mode: "praise" | "blame"): Judgement | null {
  const target = recap.players.find((p) => p.puuid === puuid);
  if (!target) return null;
  const team = recap.players.filter((p) => p.teamId === target.teamId);
  // Deathmatch puts everyone on their own team: rank the lobby instead.
  const judged = team.length >= 3 ? team : recap.players;
  const metric = metricFor(judged);
  const ranked = rank(judged, metric);
  const lobby = rank(recap.players);
  const place = ranked.findIndex((p) => p.puuid === puuid) + 1;
  const standing: Standing = place === 1 ? "top" : place === ranked.length ? "bottom" : "mid";
  const last = ranked[ranked.length - 1] ?? null;
  return {
    mode,
    recap,
    target,
    ranked,
    metric,
    place,
    lobbyPlace: lobby.findIndex((p) => p.puuid === puuid) + 1,
    standing,
    culprit: mode === "blame" && standing === "top" && last && last.puuid !== puuid ? last : null,
    hero: mode === "praise" && standing === "bottom" && ranked[0] && ranked[0].puuid !== puuid ? ranked[0] : null,
    other: mode === "blame" ? (last && last.puuid !== puuid ? last : (ranked[ranked.length - 2] ?? null)) : ranked[0] && ranked[0].puuid !== puuid ? ranked[0] : (ranked[1] ?? null),
  };
}

function judgedFill(template: string, j: Judgement, nameOf: (p: RecapPlayer) => string): string {
  const p = j.target;
  const kda = p.kills === null ? "no stats" : `${p.kills}/${p.deaths}/${p.assists}`;
  const other = j.other;
  return rated(template, p, j.metric)
    .replaceAll("{name}", nameOf(p))
    .replaceAll("{acs}", String(p.acs ?? "?"))
    .replaceAll("{kda}", kda)
    .replaceAll("{place}", String(j.place))
    .replaceAll("{of}", String(j.ranked.length))
    .replaceAll("{other}", other ? nameOf(other) : "the rest of the team");
}

/** A built-in line for the judgement, the same one for a given match and player (and `variant`, for another line). */
export function cannedJudgement(j: Judgement, nameOf: (p: RecapPlayer) => string, variant = 0): string {
  const pool = lines.judged[j.mode][j.standing];
  let h = 0;
  for (const c of j.recap.matchId + j.target.puuid) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  h = (h + variant) >>> 0;
  return judgedFill(pool[h % pool.length] as string, j, nameOf);
}

/** The prompt for one player's line: their facts, their verdict, who {other} is, and examples that fit. */
export function judgementPrompt(j: Judgement, names: CatalogNames | null, variant = 0): Prompt {
  const place = PLACE_NAME[j.metric];
  const agent = (p: RecapPlayer | null) => (p ? (names?.agents[p.agentId] ?? "a teammate") : "a teammate");
  const other = j.other ? `{other} is their team's ${j.mode === "blame" ? place.bottom : place.top} (${agent(j.other)}, ${metricValue(j.other, j.metric)} ${METRIC_NAME[j.metric]}); mention {other} only as that.` : "Don't mention anyone else.";
  const what =
    j.mode === "blame"
      ? { bottom: `Verdict: ${place.bottom.toUpperCase()}. Roast them.`, mid: "Verdict: MID. Tease them for being perfectly average: not really the problem, not the solution either.", top: `Verdict: ${place.top.toUpperCase()}. Refuse to blame them, and point at {other} instead.` }[j.standing]
      : { top: `Verdict: ${place.top.toUpperCase()}. Over-the-top hype.`, mid: "Verdict: MID. A backhanded compliment.", bottom: `Verdict: ${place.bottom.toUpperCase()}. A mock-desperate search for something to praise, and credit {other} for the carry.` }[j.standing];
  return {
    system: systemRules(
      `A friend asked you to ${j.mode} a teammate after a match. Write a short, funny paragraph about them: two or three sentences, at most 300 characters, quoting at least two of their numbers; write {name} (the literal placeholder, kept as is) for them.`,
    ),
    user: userMessage([`Facts:\n${factSheet(j.recap, j.target, names).text}`, `${what}\n${other}`, examplesSection(retrieveExamples(j.mode, j.standing, traits(j.recap, j.target), 3, variant))]),
  };
}

/** Gemini's line when there is one and it passes the checks, else a built-in one. */
export async function judgementLine(j: Judgement, names: CatalogNames | null, nameOf: (p: RecapPlayer) => string, gemini: Gemini | null, variant = 0): Promise<string> {
  const canned = cannedJudgement(j, nameOf, variant);
  if (!gemini) return canned;
  const numbers = factSheet(j.recap, j.target, names).numbers;
  try {
    const line = await askChecked(gemini, judgementPrompt(j, names, variant), { type: "OBJECT", properties: { line: { type: "STRING" } }, required: ["line"] }, `${j.mode} line`, (a) => {
      const text = (a as { line?: unknown }).line;
      return lineOk(text, numbers) && (j.other || !text.includes("{other}")) ? text : null;
    });
    return line ? line.trim().replaceAll("{name}", nameOf(j.target)).replaceAll("{other}", j.other ? nameOf(j.other) : "").slice(0, 340) : canned;
  } catch (err) {
    log.warn("judgement line from Gemini failed; using a built-in one", { error: err });
    return canned;
  }
}

// ---------- the appeal ----------

/** Who an appeal speaks for: the judged player, or the verdict's bottom frag (blame) or MVP (praise). */
/** `verdict`: the line being appealed, when known. */
export type AppealCase = { mode: "praise" | "blame"; recap: MatchRecap; player: RecapPlayer; verdict?: string };

export function cannedAppeal(c: AppealCase, nameOf: (p: RecapPlayer) => string, variant = 0): string {
  const pool = lines.appeal[c.mode];
  let h = variant;
  for (const ch of c.recap.matchId + c.player.puuid) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const p = c.player;
  const metric = metricFor(c.recap.players.filter((x) => x.teamId === p.teamId));
  return rated(pool[(h + variant) % pool.length] as string, p, metric)
    .replaceAll("{name}", nameOf(p))
    .replaceAll("{acs}", String(p.acs ?? "?"))
    .replaceAll("{kda}", p.kills === null ? "?" : `${p.kills}/${p.deaths}/${p.assists}`);
}

/** The prompt for an appeal: the verdict being appealed, the player's facts, and examples that fit. */
export function appealPrompt(c: AppealCase, names: CatalogNames | null, variant = 0): Prompt {
  const facts = factSheet(c.recap, c.player, names);
  const place = judge(c.recap, c.player.puuid, c.mode);
  return {
    system: systemRules(
      c.mode === "blame"
        ? "A player was blamed by you after a match. Write their mock courtroom appeal, like an overdramatic lawyer: argue from their real numbers (their best ones), plus one ridiculous excuse. Start with ⚖️; two or three sentences, at most 320 characters; write {name} (the literal placeholder) for them."
        : "A player was praised by you after a match. Write a salty mock objection from a hater, courtroom style, nitpicking their real numbers (their weakest ones), which the court then rejects. Start with ⚖️; two or three sentences, at most 320 characters; write {name} (the literal placeholder) for them.",
    ),
    user: userMessage([
      `Facts:\n${facts.text}`,
      c.verdict ? `The verdict being appealed: "${c.verdict}"` : null,
      examplesSection(retrieveExamples(c.mode === "blame" ? "appeal-blame" : "appeal-praise", place?.standing ?? null, traits(c.recap, c.player), 2, variant)),
    ]),
  };
}

/** The appeal: a mock defence (blame) or a mock objection (praise), from Gemini when it passes the checks, or built in. */
export async function appealLine(c: AppealCase, names: CatalogNames | null, nameOf: (p: RecapPlayer) => string, gemini: Gemini | null, variant = 0): Promise<string> {
  const canned = cannedAppeal(c, nameOf, variant);
  if (!gemini) return canned;
  const numbers = factSheet(c.recap, c.player, names).numbers;
  try {
    const line = await askChecked(gemini, appealPrompt(c, names, variant), { type: "OBJECT", properties: { line: { type: "STRING" } }, required: ["line"] }, "appeal", (a) => {
      const text = (a as { line?: unknown }).line;
      return lineOk(text, numbers) ? text : null;
    });
    return line ? line.trim().replaceAll("{name}", nameOf(c.player)).slice(0, 360) : canned;
  } catch (err) {
    log.warn("appeal from Gemini failed; using a built-in one", { error: err });
    return canned;
  }
}
