// What each agent's abilities do (src/agent-kits.json: numbers from the VALORANT Wiki, tags our own),
// turned into plain facts for the coach and the verdict lines, and the jobs a team can do.
//
// The match data says how often an ability was cast over the whole match, by slot, and nothing else.
// So a fact may say "used often" or "hardly used", never where it landed, who it hit or whether it
// was good. Whether a count is low depends on how the ability comes back: Omen's smokes do within a
// round, Brimstone's don't, and one that needs kills or soul orbs says nothing by being rare.

import type { AbilitySlot, CatalogNames } from "./catalog.ts";
import data from "./agent-kits.json" with { type: "json" };
import type { RecapPlayer } from "./recap.ts";

export type Refill = "once" | "cooldown" | "kills" | "fuel" | "pickup" | "recall" | "orbs" | "points";

export interface AbilityKit {
  name: string;
  tags: string[];
  uses?: number | null;
  points?: number;
  cost?: number | null;
  lasts_s?: number | null;
  cooldown_s?: number | null;
  refill: Refill;
}
export interface AgentKit {
  role: string;
  abilities: Record<AbilitySlot, AbilityKit>;
}

export const KITS = data.agents as unknown as Record<string, AgentKit>;
export const KIT_PATCH: string = data._patch;
const SLOTS: AbilitySlot[] = ["grenade", "ability1", "ability2", "ultimate"];

/** A smoke shorter than this is cover for one move, never a controller's smoke. */
const LONG_SMOKE_S = 8;
/** Below this share of what they get every round, an ability was hardly used; above the other, often. */
const HARDLY = 0.2;
const OFTEN = 0.7;

const same = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "accent" }) === 0;
const longSight = (k: AbilityKit) => k.refill === "fuel" || (k.lasts_s ?? 0) >= LONG_SMOKE_S;

/** Agents without a kit and abilities whose name no longer matches the game's. Empty when all is well. */
export function kitProblems(names: CatalogNames): string[] {
  return Object.entries(names.agents).flatMap(([id, agent]) => {
    const kit = KITS[agent];
    if (!kit) return [`${agent}: no kit`];
    return SLOTS.flatMap((slot) => {
      const now = names.abilities?.[id]?.[slot];
      return now && !same(now, kit.abilities[slot].name) ? [`${agent}: ${kit.abilities[slot].name} is now ${now}`] : [];
    });
  });
}

/** One ability's kit, unless the game now calls it something else: then its numbers may be stale too. */
function kitOf(p: RecapPlayer, slot: AbilitySlot, names: CatalogNames | null): AbilityKit | null {
  const kit = KITS[names?.agents[p.agentId] ?? ""]?.abilities[slot];
  const now = names?.abilities?.[p.agentId]?.[slot];
  return kit && (!now || same(now, kit.name)) ? kit : null;
}

function kindOf(k: AbilityKit): string {
  return k.tags.map((t) => (t === "smoke" ? (longSight(k) ? "long smoke" : "short smoke") : t)).join(" + ");
}

function comesBack(k: AbilityKit): string {
  switch (k.refill) {
    case "once":
      return "doesn't come back during a round";
    case "cooldown":
      return k.cooldown_s ? `comes back after ${k.cooldown_s} s` : "comes back during a round";
    case "kills":
      return "comes back by getting kills";
    case "fuel":
      return "runs on fuel that refills";
    case "pickup":
      return "comes back when picked up";
    case "recall":
      return "comes back after it's recalled or destroyed";
    case "orbs":
      return "needs a soul orb";
    case "points":
      return `ultimate, ${k.points ?? "?"} points`;
  }
}

/** "used often", "hardly used", or nothing to say. Judged only where the round itself gives them the uses. */
export function usage(k: AbilityKit, casts: number, rounds: number): "often" | "hardly" | null {
  if (!["once", "cooldown", "recall", "pickup"].includes(k.refill) || !k.uses || rounds <= 0) return null;
  const share = casts / (k.uses * rounds);
  return share < HARDLY ? "hardly" : share >= OFTEN ? "often" : null;
}

/** One line per ability the player has: what it is, how it comes back, and how often it was cast. */
export function kitFacts(p: RecapPlayer, names: CatalogNames | null, rounds: number): string[] {
  const casts = p.abilities;
  if (!casts) return [];
  return SLOTS.flatMap((slot) => {
    const k = kitOf(p, slot, names);
    const name = k?.name ?? names?.abilities?.[p.agentId]?.[slot];
    if (!name) return [];
    const count = `used ${casts[slot]} times in ${rounds} rounds`;
    if (!k) return [`${name}: ${count}.`];
    const about = [kindOf(k), k.uses ? `${k.uses} ${k.uses === 1 ? "use" : "uses"} a round` : null, k.lasts_s ? `lasts ${k.lasts_s} s` : null, comesBack(k)].filter(Boolean).join(", ");
    const said = usage(k, casts[slot], rounds);
    return [`${name}: ${about}; ${count}${said ? ` (${said === "often" ? "used often" : "hardly used"})` : ""}.`];
  });
}

/** What the model must not read into a cast count. */
export const KIT_RULE =
  "Ability facts say what an ability is and how often it was cast over the match. You may say it was used often or hardly at all. Never say where it landed, who it hit, or whether it was used well: nobody knows that.";

// ---------- the jobs a team can do ----------

export type Job = "open" | "block" | "find" | "alone" | "stop" | "alive" | "shut";

/** One table, so it can be read and argued with. Ultimates don't count: they aren't there every round. */
export const JOBS: Record<Job, (k: AbilityKit) => boolean> = {
  open: (k) => k.tags.some((t) => ["mobility", "flash", "nearsight", "concuss"].includes(t)),
  block: (k) => k.tags.some((t) => ["smoke", "wall"].includes(t)) && longSight(k),
  find: (k) => k.tags.includes("reveal"),
  alone: (k) => k.tags.some((t) => ["trap", "barrier", "turret"].includes(t)),
  stop: (k) => k.tags.some((t) => ["molly", "burst", "slow"].includes(t)),
  alive: (k) => k.tags.some((t) => ["heal", "revive", "shield", "buff"].includes(t)),
  shut: (k) => k.tags.some((t) => ["suppress", "antiutil"].includes(t)),
};

/**
 * A job nobody on a full team of five could do, the most basic first; null when there's none, or
 * when an agent is unknown. "shut" (suppressing abilities) is never named: about two teams in three
 * lack it (111 of 176 checked on 2026-12-24), so it says nothing about a match.
 */
export function missingJob(agents: (string | undefined)[]): Exclude<Job, "shut"> | null {
  const kits = agents.map((a) => (a ? KITS[a] : undefined));
  if (kits.length !== 5 || kits.some((k) => !k)) return null;
  const basic = SLOTS.filter((s) => s !== "ultimate");
  const can = (job: Job) => kits.some((k) => basic.some((s) => JOBS[job](k!.abilities[s])));
  return (["block", "find", "open", "stop", "alone", "alive"] as const).find((job) => !can(job)) ?? null;
}
