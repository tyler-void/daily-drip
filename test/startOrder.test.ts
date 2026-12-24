import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The test bot runs without recaps, and no test starts the whole bot, so a `const` made after the call
// that needs it only fails in production ("Cannot access 'eventStore' before initialization", 2026-12-24).
test("everything startRecaps uses from main.ts exists by the time it's called", () => {
  const lines = readFileSync(new URL("../src/main.ts", import.meta.url), "utf8").split("\n");
  const call = lines.findIndex((l) => l.includes("startRecaps()") && !l.startsWith("function"));
  const from = lines.findIndex((l) => l.startsWith("function startRecaps"));
  const body = lines.slice(from, lines.findIndex((l, i) => i > from && l === "}")).join("\n").replace(/\/\/.*$/gm, "");
  expect(call).toBeGreaterThan(-1);
  expect(body.length).toBeGreaterThan(1000);
  const later = lines.flatMap((l, i) => (i > call ? [/^(?:const|let|class) (\w+)/.exec(l)?.[1] ?? []].flat() : []));
  expect(later.filter((name) => new RegExp(`(?<![.\\w])${name}\\b(?!:)`).test(body))).toEqual([]);
});
