import { expect, test } from "bun:test";
import type { CatalogNames } from "../src/catalog.ts";
import { coachPrompt, createCoach } from "../src/coach.ts";
import { DEFAULT_GEMINI_MODELS } from "../src/gemini.ts";
import type { MatchRecap, RecapPlayer } from "../src/recap.ts";

const names: CatalogNames = { maps: { "/Game/Maps/Ascent/Ascent": "Ascent" }, agents: { jett: "Jett" }, ranks: {} };
const player = (puuid: string, riotName: string, teamId: string): RecapPlayer => ({
  puuid, riotName, teamId, partyId: null, agentId: "jett", tier: 0, kills: 10, deaths: 12, assists: 3, acs: 180, hsPercent: 20, adr: 120, kast: 70, firstKills: 2, firstDeaths: 4, fourKs: 0, aces: 1, plants: 1, defuses: 0,
});
const recap: MatchRecap = {
  matchId: "m1", mapId: "/Game/Maps/Ascent/Ascent", queue: "competitive", startedAt: "2026-12-01T00:00:00.000Z", lengthMinutes: 40, completed: true, rounds: 23,
  teams: [{ teamId: "Blue", won: false, roundsWon: 10 }, { teamId: "Red", won: true, roundsWon: 13 }],
  players: [player("me", "Secret Name#VN1", "Blue"), player("mate", "Other#2", "Blue"), player("enemy", "Enemy#3", "Red")],
};
const answer = (items: unknown) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(items) }] } }] }), { status: 200 });

test("the prompt has the numbers and marks who to coach, but never a Riot ID", () => {
  const { prompt, labels } = coachPrompt(recap, ["me"], names);
  expect(labels.get("me")).toBe("P1");
  expect(prompt).toContain("P1 | (COACH) | team Blue | Jett | Duelist | K/D/A 10/12/3 | ACS 180 | ADR 120 | hits head/body/legs 20%/n/a/n/a | damage taken per round n/a | AFK rounds n/a | first kills 2 | first deaths 4");
  expect(prompt).toContain("first deaths 4 | KAST 70% |");
  expect(prompt).toContain("Sentinel: start from staying alive and KAST");
  expect(prompt).toContain("aces 1");
  expect(prompt).toContain("Competitive on Ascent, 23 rounds");
  expect(prompt).toContain("The coached team lost.");
  expect(prompt).not.toContain("P2 | (COACH)");
  for (const secret of ["Secret", "VN1", "Other#2", "Enemy"]) expect(prompt).not.toContain(secret);
});

test("tips map back by label, only for coached players, are cached per match, and the key goes in a header", async () => {
  const calls: { url: string; init: RequestInit }[] = [];
  const fake = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer([{ player: "P1", tip: "Trade your entries." }, { player: "P3", tip: "not coached" }]);
  }) as unknown as typeof fetch;
  const coach = createCoach({ key: "k".repeat(39), fetch: fake });
  expect(await coach.tips(recap, ["me"], names)).toEqual({ me: "Trade your entries." });
  expect(await coach.tips(recap, ["me"], names)).toEqual({ me: "Trade your entries." });
  expect(calls).toHaveLength(1);
  expect(calls[0]!.url).not.toContain("k".repeat(39));
  expect((calls[0]!.init.headers as Record<string, string>)["x-goog-api-key"]).toBe("k".repeat(39));
  const schema = JSON.parse(String(calls[0]!.init.body)).generationConfig.responseSchema;
  expect(schema.items.properties.player.enum).toEqual(["P1"]);
});

test("the chain: busy, out of quota or a timeout moves on to the next model; a bad key stops; all failing gives no tips", async () => {
  const tried: string[] = [];
  const chain = (async (url: string) => {
    const m = url.split("/models/")[1]!.split(":")[0]!;
    tried.push(m);
    if (m === DEFAULT_GEMINI_MODELS[0]) return new Response("{}", { status: 503 });
    if (m === DEFAULT_GEMINI_MODELS[1]) throw new DOMException("The operation timed out.", "TimeoutError");
    return answer([{ player: "P1", tip: "from the last model" }]);
  }) as unknown as typeof fetch;
  expect(await createCoach({ key: "k".repeat(39), fetch: chain }).tips(recap, ["me"], names)).toEqual({ me: "from the last model" });
  expect(tried).toEqual([...DEFAULT_GEMINI_MODELS]);

  const quota: string[] = [];
  const own = (async (url: string) => {
    quota.push(url.split("/models/")[1]!.split(":")[0]!);
    return quota.length === 1 ? new Response("{}", { status: 429 }) : answer([{ player: "P1", tip: "b" }]);
  }) as unknown as typeof fetch;
  expect(await createCoach({ key: "k".repeat(39), model: "model-a, model-b", fetch: own }).tips(recap, ["me"], names)).toEqual({ me: "b" });
  expect(quota).toEqual(["model-a", "model-b"]);

  const badKey: string[] = [];
  const forbidden = (async (url: string) => {
    badKey.push(url);
    return new Response("{}", { status: 403 });
  }) as unknown as typeof fetch;
  expect(await createCoach({ key: "k".repeat(39), fetch: forbidden }).tips(recap, ["me"], names)).toEqual({});
  expect(badKey).toHaveLength(1);
});
