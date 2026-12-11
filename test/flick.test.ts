import { describe, expect, test } from "bun:test";
import { makeFlick } from "../src/flick.ts";

const names: Record<string, string> = { a: "Ana", b: "Bao" };
const nameOf = (id: string) => names[id] ?? null;

describe("flick", () => {
  test("keeps each player's best round and the crew's best", () => {
    let t = Date.UTC(2026, 11, 11, 10);
    const f = makeFlick(nameOf, () => t);
    expect(f.view("a")).toEqual({ mine: null, crew: null });
    expect(f.submit("a", 240)).toEqual({ mine: 240, crew: { name: "Ana", ms: 240 } });
    t += 5000;
    expect(f.submit("a", 300)?.mine).toBe(240); // a slower round doesn't replace the best
    expect(f.submit("b", 210)).toEqual({ mine: 210, crew: { name: "Bao", ms: 210 } });
    expect(f.view("a")).toEqual({ mine: 240, crew: { name: "Bao", ms: 210 } });
  });

  test("refuses unbelievable scores and rounds sent too fast", () => {
    let t = Date.UTC(2026, 11, 11, 10);
    const f = makeFlick(nameOf, () => t);
    expect(f.submit("a", 50)).toBeNull();
    expect(f.submit("a", 250.5)).toBeNull();
    expect(f.submit("a", "250")).toBeNull();
    expect(f.submit("a", 250)?.mine).toBe(250);
    t += 500;
    expect(f.submit("a", 200)).toBeNull();
  });

  test("starts a new board at 00:00 UTC, with the shop", () => {
    let t = Date.UTC(2026, 11, 11, 23, 59);
    const f = makeFlick(nameOf, () => t);
    f.submit("a", 220);
    t = Date.UTC(2026, 11, 12, 0, 1);
    expect(f.view("a")).toEqual({ mine: null, crew: null });
  });
});
