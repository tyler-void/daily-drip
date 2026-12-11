import { describe, expect, test } from "bun:test";
import { helpEmbed, type HelpInfo, nextReset } from "../src/help.ts";

const all: HelpInfo = { linking: true, recaps: true, shopChannelId: "100", recapChannelId: "200" };
const NOW = Date.UTC(2026, 10, 24, 18, 30);
const text = (e: ReturnType<typeof helpEmbed>) => [e.description, ...(e.fields ?? []).flatMap((f) => [f.name, f.value])].join("\n");

test("the next reset is the coming 00:00 UTC, as a Discord timestamp", () => {
  expect(nextReset(NOW)).toBe(`<t:${Date.UTC(2026, 10, 25) / 1000}:t>`);
});

test("everything switched on: /drip and its buttons, the post buttons, /recap, /blame and /praise, the channels and the reset time", () => {
  const t = text(helpEmbed(all, { isOwner: false, shared: false, now: NOW }));
  for (const want of ["/drip", "Link Riot account", "My shop", "Wishlist", "Preview a skin", "Add to my wishlist", "/recap player: match:", "/blame player:", "/praise player:", "Coach me", "Another line", "Appeal"]) expect(t).toContain(want);
  expect(t).toContain("<#100>");
  expect(t).toContain("<#200>");
  expect(t).toContain(nextReset(NOW));
  expect(t).not.toContain("Remove someone's recaps");
});

test("features that are off aren't listed", () => {
  const t = text(helpEmbed({ ...all, linking: false, recaps: false }, { isOwner: true, shared: false, now: NOW }));
  expect(t).not.toContain("Link Riot account");
  expect(t).not.toContain("/recap");
  expect(t).not.toContain("/blame");
  expect(t).toContain("My shop");
});

test("the owner's remove shows to the owner, privately; never in a shared post", () => {
  expect(text(helpEmbed(all, { isOwner: true, shared: false, now: NOW }))).toContain("Remove someone's recaps");
  const shared = helpEmbed(all, { isOwner: true, shared: true, now: NOW });
  expect(text(shared)).not.toContain("Remove someone's recaps");
  expect(shared.footer?.text).not.toContain("Only you");
});

test("every field fits Discord's 1,024-character limit", () => {
  for (const f of helpEmbed(all, { isOwner: true, shared: false, now: NOW }).fields ?? []) expect(f.value.length).toBeLessThanOrEqual(1024);
});

describe("the help page for the web app", () => {
  test("has the embed's sections as plain lines, with channel mentions turned into names", async () => {
    const { helpPage } = await import("../src/help.ts");
    const page = helpPage({ linking: true, recaps: true, shopChannelId: "111", recapChannelId: "222" }, { isOwner: false, now: Date.UTC(2026, 11, 11) }, (id) => (id === "111" ? "daily-shop" : null));
    expect(page.title.length).toBeGreaterThan(0);
    const text = JSON.stringify(page);
    expect(text).toContain("#daily-shop");
    expect(text).toContain("#channel");
    expect(text).not.toContain("<#");
    expect(page.sections.every((s) => s.lines.length > 0)).toBe(true);
  });
});
