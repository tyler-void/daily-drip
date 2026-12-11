import { expect, test } from "bun:test";
import { masteryUrl, parseMastery } from "../src/riot/store.ts";

// The shape posted in techchrism/valorant-api-docs issue #71 (Jett, ids as there), plus edge cases.
test("mastery: levels by agent UUID; missing levels are null; junk and empty agents are skipped", () => {
  const body = {
    Bonsais: [
      { BonsaiID: "ADD6443A-41BD-E414-F6AD-E58D267F4E95", HypeID: "86c14974-4fd7-f5b9-abdb-0795c6385cdf", Flourish: { ShortLevel: 2, PreviousShortLevel: 10, LongLevel: 12, Points: 13225, PointsVersion: 5 }, TrackProgressList: [{ TrackID: "x", TrackLevel: 12 }] },
      { BonsaiID: "8e253930-4c05-31dd-1b6c-968525494517", Flourish: { LongLevel: 4 } },
      { BonsaiID: "no-progress", Flourish: {} },
      { BonsaiID: 7, Flourish: { LongLevel: 3 } },
      { BonsaiID: "bad-levels", Flourish: { ShortLevel: -1, LongLevel: "9" } },
    ],
  };
  expect(parseMastery(body)).toEqual({
    "add6443a-41bd-e414-f6ad-e58d267f4e95": { act: 2, prevAct: 10, life: 12 },
    "8e253930-4c05-31dd-1b6c-968525494517": { act: null, prevAct: null, life: 4 },
  });
  expect(parseMastery({})).toEqual({});
});

test("mastery: read from the player's bloomline record on their shard", () => {
  expect(masteryUrl({ shard: "ap", puuid: "p-1" } as never)).toBe("https://pd.ap.a.pvp.net/bloomline/v0/players/p-1");
});
