// The lines under a recap from its rounds: silly peeks with the reasons that fired, and bullets
// landed. Only for people with recaps on. They say what the data says, never what someone saw or meant.

import { escapeMarkdown } from "discord.js";
import type { CatalogNames } from "../catalog.ts";
import { bullets, eventsOf, type PlayerEvents, type Reason } from "../events.ts";
import type { MatchRecap } from "../recap.ts";
import { roleOf } from "../roles.ts";
import { fill, S } from "../strings.ts";

const SHOWN = 3;

export function reasonText(r: Reason): string {
  switch (r.kind) {
    case "first":
      return S().peekFirst;
    case "noDamage":
      return S().peekNoDamage;
    case "alone":
      return S().peekAlone;
    case "sameSpot":
      return fill(S().peekSpot, { n: r.round });
  }
}

/** One player's lines; empty when there's nothing to say. */
export function playerLines(e: PlayerEvents): string[] {
  const out: string[] = [];
  const silly = e.deaths.filter((d) => d.silly);
  if (silly.length) {
    const rounds = silly.slice(0, SHOWN).map((d) => `**${fill(S().peekRound, { n: d.round })}** ${(d.silly ?? []).map(reasonText).join(", ")}`);
    if (silly.length > SHOWN) rounds.push(fill(S().peekMore, { n: silly.length - SHOWN }));
    out.push(`${fill(silly.length === 1 ? S().peeksOne : S().peeks, { n: silly.length, rounds: e.rounds.length })}: ${rounds.join(" · ")}`);
  }
  const b = bullets(e);
  const hits = b.head + b.body + b.legs;
  if (b.rounds > 0 && hits > 0) {
    const share = (n: number) => Math.round((100 * n) / hits);
    out.push(
      [
        fill(S().bulletsLanded, { hits: (hits / b.rounds).toFixed(1), head: share(b.head), body: share(b.body), legs: share(b.legs) }),
        b.noKill ? fill(S().bulletsNoKill, { n: b.noKill }) : null,
        b.shotgunRounds ? fill(S().bulletsShotgun, { n: b.shotgunRounds }) : null,
      ]
        .filter(Boolean)
        .join(" · "),
    );
  }
  return out;
}

/** The text for these players of a match, or undefined when the match has no rounds to read. */
export function roundText(recap: MatchRecap, puuids: string[], names: CatalogNames | null, riotNames: Record<string, string> = {}): string | undefined {
  if (!recap.roundLog) return undefined;
  const teamOf = new Map(recap.players.map((p) => [p.puuid, p.teamId]));
  const blocks = recap.players
    .filter((p) => puuids.includes(p.puuid))
    .flatMap((p) => {
      const agent = names?.agents[p.agentId] ?? "?";
      const lines = playerLines(eventsOf(recap.roundLog as NonNullable<MatchRecap["roundLog"]>, teamOf, p.puuid, agent, roleOf(p, names)));
      const name = (p.riotName ?? riotNames[p.puuid] ?? agent).split("#")[0] as string;
      return lines.length ? [[`**${escapeMarkdown(name)}**`, ...lines].join("\n")] : [];
    });
  return blocks.length ? blocks.join("\n") : undefined;
}
