// Who plays what: a player's usual role, from the match log, for the coach and the verdict lines.
// It is only ever described, never scored.

import type { CatalogNames } from "./catalog.ts";
import { KITS } from "./kits.ts";
import type { MatchRow } from "./matchLog.ts";
import type { RecapPlayer } from "./recap.ts";

const WINDOW = 30;
const ENOUGH = 10;

export interface RoleProfile {
  matches: number;
  /** The role of at least half their matches, "flex" when none is or two are, null under 10 matches. */
  main: string | null;
  /** Share of matches per role, most played first. */
  shares: { role: string; percent: number }[];
  topAgents: string[];
}

/** From their latest 30 competitive matches. Rows from before roles were logged use the agent's role today. */
export function roleProfile(rows: MatchRow[], puuid: string): RoleProfile {
  const mine = rows
    .filter((r) => r.puuid === puuid && r.queue === "competitive")
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, WINDOW);
  const count = (of: (r: MatchRow) => string | null | undefined) => {
    const c = new Map<string, number>();
    for (const r of mine) {
      const key = of(r);
      if (key) c.set(key, (c.get(key) ?? 0) + 1);
    }
    return [...c].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const roles = count((r) => r.role ?? KITS[r.agent]?.role);
  const top = roles[0];
  return {
    matches: mine.length,
    main: mine.length < ENOUGH || !top ? null : top[1] / mine.length >= 0.5 && roles[1]?.[1] !== top[1] ? top[0] : "flex",
    shares: roles.map(([role, n]) => ({ role, percent: Math.round((100 * n) / mine.length) })),
    topAgents: count((r) => (r.agent === "?" ? null : r.agent)).slice(0, 3).map(([a]) => a),
  };
}

let profiles: (puuid: string) => RoleProfile | null = () => null;

/** Where the prompts get a player's profile (main.ts points it at the match log). */
export function setRoleProfiles(of: (puuid: string) => RoleProfile | null): void {
  profiles = of;
}

/** The agent's role as the catalog has it now, else the kits'. */
export function roleOf(p: RecapPlayer, names: CatalogNames | null): string | null {
  return names?.agentLooks?.[p.agentId]?.role ?? KITS[names?.agents[p.agentId] ?? ""]?.role ?? null;
}

/** "Role this match: Sentinel. Usually plays Duelist (62% of their last 30 competitive matches), so off-role here." */
export function roleFact(p: RecapPlayer, names: CatalogNames | null): string | null {
  const role = roleOf(p, names);
  if (!role) return null;
  const usual = profiles(p.puuid);
  const now = `Role this match: ${role}.`;
  if (!usual?.main) return `${now} Usual role: not enough matches to say.`;
  const over = `their last ${usual.matches} competitive matches`;
  if (usual.main === "flex") return `${now} Usual role: flex (no one role makes up most of ${over}).`;
  return `${now} Usually plays ${usual.main} (${usual.shares[0]?.percent}% of ${over})${usual.main === role ? "" : ", so off-role here"}.`;
}
