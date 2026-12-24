// The coach: one short tip per tracked player on what to work on, from the match's numbers alone,
// written by Gemini. Optional: without GEMINI_API_KEY there are no tips and recaps are unchanged.
//
// Only numbers, agents, the map and the mode go to Google; players are labelled P1..P10, never by
// Riot ID or Discord name. Tips are cached per match, so the RR edit of a recap doesn't ask again.

import type { CatalogNames } from "./catalog.ts";
import { createGemini, type Gemini } from "./gemini.ts";
import { KIT_RULE } from "./kits.ts";
import { log } from "./log.ts";
import { type MatchRecap, type RecapPlayer, teamResult } from "./recap.ts";
import { roleFact, roleOf } from "./roles.ts";
import { queueName } from "./notify/recapMessage.ts";
import { playerExtras, verdictLines } from "./verdict.ts";

/** The tips come in the same language as the blame and praise lines (VERDICT_LANGUAGE / the lines file). */
function tipLanguage(): string {
  const language = verdictLines().language;
  return language.toLowerCase() === "english"
    ? "Write each tip in English."
    : `Write each tip entirely in ${language}, the way ${language}-speaking players talk; English game words (ACS, ADR, K/D/A, HS, agent, ability and weapon names) are fine.`;
}

const TIP_MAX = 280;

export interface CoachDeps {
  key: string;
  model?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
  /** A shared Gemini client; otherwise one is made from the fields above. */
  gemini?: Gemini;
}

export type Tips = Record<string, string>;

export interface Coach {
  /** PUUID -> tip, for the tracked players Gemini answered for. Never throws: failures give {}. */
  tips(recap: MatchRecap, tracked: string[], names: CatalogNames | null): Promise<Tips>;
}

/**
 * The parts of the Performance Score, each compared with this lobby's average in words: Riot adjusts
 * the kills and deaths in it, so as numbers they'd contradict the K/D beside them. Utility is left
 * out: it counts casts, and some agents have far more to cast than others (the kit facts judge that).
 */
export function scoreParts(recap: MatchRecap, p: RecapPlayer): string | null {
  if (!p.perfParts) return null;
  const parts = { damage: "damage", kills: "kills", deaths: "staying alive", trades: "trades", assists: "assists" } as const;
  const words = (Object.keys(parts) as (keyof typeof parts)[]).map((key) => {
    const mine = p.perfParts?.[key];
    const all = recap.players.map((x) => x.perfParts?.[key]).filter((x): x is number => typeof x === "number");
    if (mine == null || all.length < 5) return `${parts[key]} unknown`;
    const mean = all.reduce((a, b) => a + b, 0) / all.length;
    const spread = Math.sqrt(all.reduce((a, b) => a + (b - mean) ** 2, 0) / all.length);
    const z = spread > 0 ? (mine - mean) / spread : 0;
    return `${parts[key]} ${z >= 0.75 ? "well above" : z <= -0.75 ? "well below" : "about"} the lobby's average`;
  });
  return `parts of their Performance Score: ${words.join(", ")}`;
}

/** The prompt: the whole lobby's numbers, with the players to coach marked. Pure, for tests. */
export function coachPrompt(recap: MatchRecap, tracked: string[], names: CatalogNames | null): { prompt: string; labels: Map<string, string> } {
  const labels = new Map(recap.players.map((p, i) => [p.puuid, `P${i + 1}`]));
  const result = teamResult(recap, tracked);
  const map = recap.mapName ?? names?.maps[recap.mapId] ?? names?.maps[recap.mapId.toLowerCase()] ?? "unknown map";
  const v = (x: number | null | undefined, suffix = "") => (x === null || x === undefined ? "n/a" : `${x}${suffix}`);
  const line = (p: RecapPlayer) =>
    [
      labels.get(p.puuid),
      tracked.includes(p.puuid) ? "(COACH)" : "",
      `team ${p.teamId}`,
      names?.agents[p.agentId] ?? "unknown agent",
      roleOf(p, names) ?? "",
      `K/D/A ${p.kills ?? "n/a"}/${p.deaths ?? "n/a"}/${p.assists ?? "n/a"}`,
      `ACS ${v(p.acs)}`,
      p.perf != null ? `Performance Score ${p.perf}` : "",
      `ADR ${v(p.adr)}`,
      `hits head/body/legs ${v(p.hsPercent, "%")}/${v(p.bodyPercent, "%")}/${v(p.legPercent, "%")}`,
      `damage taken per round ${v(p.damageTaken)}`,
      `AFK rounds ${v(p.afkRounds)}`,
      `first kills ${v(p.firstKills)}`,
      `first deaths ${v(p.firstDeaths)}`,
      `KAST ${v(p.kast, "%")}`,
      `4Ks ${v(p.fourKs)}`,
      `aces ${v(p.aces)}`,
      `plants ${v(p.plants)}`,
      `defuses ${v(p.defuses)}`,
      // For the coached players: their usual role, the parts of their score, their abilities and money.
      ...(tracked.includes(p.puuid) ? [roleFact(p, names) ?? "", scoreParts(recap, p) ?? "", ...playerExtras(p, names, recap.rounds)] : []),
    ]
      .filter(Boolean)
      .join(" | ");
  const teams = recap.teams.map((t) => `team ${t.teamId}: ${t.roundsWon}${t.won ? " (won)" : ""}`).join(", ");
  const prompt = [
    "You are a VALORANT coach. From one match's statistics alone, tell each player marked (COACH) the one area that would help them most next game.",
    "Rules: base every tip on their numbers compared with the rest of this lobby (name the numbers); one or two sentences, at most 240 characters; concrete and actionable;",
    "no generic praise, no greetings; don't invent anything the numbers don't show (no positions or comms).",
    "Coach the role they played. A Duelist: start from kills, first kills and first deaths. A Controller or Initiator: start from KAST, how often they used their abilities, assists and trades. A Sentinel: start from staying alive and KAST, then their abilities and assists. (KAST: the share of rounds with a kill, an assist, survival or a traded death.) If they were off-role, take that into account. Something unknown is unknown, not zero.",
    KIT_RULE,
    "Answer with the player's label exactly as given (P1, P2, ...), one entry per (COACH) player; write to them as \"you\".",
    tipLanguage(),
    `Match: ${queueName(recap.queue)} on ${map}, ${recap.rounds} rounds, ${recap.lengthMinutes} min. Score: ${teams}.${result && result.kind !== "split" ? ` The coached team ${result.kind === "victory" ? "won" : result.kind === "defeat" ? "lost" : "drew"}.` : ""}`,
    "Players:",
    ...recap.players.map(line),
    // The language again at the end, so the long player list doesn't pull the tips back into English.
    `Remember: ${tipLanguage()}`,
  ].join("\n");
  return { prompt, labels };
}

export function createCoach(deps: CoachDeps): Coach {
  const gemini = deps.gemini ?? createGemini(deps);
  const cache = new Map<string, Promise<Tips>>();

  async function ask(recap: MatchRecap, tracked: string[], names: CatalogNames | null): Promise<Tips> {
    const { prompt, labels } = coachPrompt(recap, tracked, names);
    const coached = tracked.flatMap((puuid) => labels.get(puuid) ?? []);
    if (coached.length === 0) return {};
    const answers = await gemini.json(
      prompt,
      {
        type: "ARRAY",
        // The label exactly ("P3"): without the enum, models answer with agent names.
        items: { type: "OBJECT", properties: { player: { type: "STRING", enum: coached }, tip: { type: "STRING" } }, required: ["player", "tip"] },
      },
      { what: "coach tips" },
    );
    const byLabel = new Map([...labels].map(([puuid, label]) => [label, puuid]));
    const tips: Tips = {};
    for (const a of Array.isArray(answers) ? answers : []) {
      const label = typeof a?.player === "string" ? a.player.trim() : "";
      const puuid = byLabel.get(label);
      const tip = typeof a?.tip === "string" ? a.tip.trim() : "";
      if (puuid && tracked.includes(puuid) && tip) tips[puuid] = tip.length > TIP_MAX ? `${tip.slice(0, TIP_MAX - 1)}…` : tip;
    }
    return tips;
  }

  return {
    tips(recap, tracked, names) {
      const key = `${recap.matchId}|${[...tracked].sort().join(",")}`;
      let found = cache.get(key);
      if (!found) {
        found = ask(recap, tracked, names).catch((err: unknown) => {
          log.warn("coach tips failed; the recap goes out without them", { error: err });
          cache.delete(key);
          return {};
        });
        cache.set(key, found);
        // Keep the newest 50 matches.
        if (cache.size > 50) cache.delete(cache.keys().next().value as string);
      }
      return found;
    },
  };
}
