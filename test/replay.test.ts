import { expect, test } from "bun:test";
import type { MatchEvents, PlayerEvents, Point } from "../src/events.ts";
import { createGif, paletteOf } from "../src/notify/gif.ts";
import { recapButtons } from "../src/notify/recapMessage.ts";
import { countsOf, movingSvg, renderReplay, REPLAY_SIZE, stillSvg } from "../src/notify/replay.ts";
import { createReplayCommands } from "../src/replayCommands.ts";
import { type Roster, turnOff, turnOn } from "../src/roster.ts";

/** Reads a GIF back the way a viewer does: every frame as full RGB, and how long it stays. */
function decode(gif: Uint8Array): { width: number; height: number; frames: { rgb: Uint8Array; ms: number }[] } {
  const u16 = (i: number) => gif[i]! | (gif[i + 1]! << 8);
  const [width, height] = [u16(6), u16(8)];
  const canvas = new Uint8Array(width * height * 3);
  const frames: { rgb: Uint8Array; ms: number }[] = [];
  let i = 13 + 768;
  let ms = 0;
  let clear = -1;
  while (gif[i] !== 0x3b) {
    if (gif[i] === 0x21) {
      if (gif[i + 1] === 0xf9) [ms, clear] = [u16(i + 4) * 10, gif[i + 3]! & 1 ? gif[i + 6]! : -1];
      for (i += 2; gif[i] !== 0; ) i += gif[i]! + 1;
      i++;
      continue;
    }
    expect(gif[i]).toBe(0x2c);
    const [x0, y0, w, h] = [u16(i + 1), u16(i + 3), u16(i + 5), u16(i + 7)];
    const min = gif[i + 10]!;
    const data: number[] = [];
    for (i += 11; gif[i] !== 0; i += gif[i]! + 1) data.push(...gif.subarray(i + 1, i + 1 + gif[i]!));
    i++;
    const out: number[] = [];
    let table: number[][] = [];
    let size = min + 1;
    let last: number[] | null = null;
    for (let bit = 0; ; ) {
      let code = 0;
      for (let b = 0; b < size; b++, bit++) code |= ((data[bit >> 3]! >> (bit & 7)) & 1) << b;
      if (code === 257) break;
      if (code === 256) {
        [table, size, last] = [Array.from({ length: 258 }, (_, n) => [n]), min + 1, null];
        continue;
      }
      const run: number[] = table[code] ?? [...last!, last![0]!];
      out.push(...run);
      if (last && table.length < 4096) table.push([...last, run[0]!]);
      if (table.length === 1 << size && size < 12) size++;
      last = run;
    }
    expect(out).toHaveLength(w * h);
    out.forEach((c, n) => {
      if (c === clear) return;
      const at = ((y0 + Math.floor(n / w)) * width + x0 + (n % w)) * 3;
      canvas.set(gif.subarray(13 + c * 3, 16 + c * 3), at);
    });
    frames.push({ rgb: canvas.slice(), ms });
  }
  return { width, height, frames };
}

test("the GIF writer: read back, every pixel of every frame is its colour, also past the point where the code table starts over", () => {
  const [w, h] = [160, 120];
  let seed = 7;
  const noise = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) >> 16;
  const colours = Array.from({ length: 200 }, (_, i) => [(i % 6) * 48 + 2, (Math.floor(i / 6) % 6) * 48 + 2, Math.floor(i / 36) * 40 + 2]);
  const picture = () => Uint8Array.from({ length: w * h }, () => 0).reduce((all, _, i) => (all.set([...colours[noise() % 200]!, 255], i * 4), all), new Uint8Array(w * h * 4));
  const first = picture();
  const second = first.slice(); // one corner changes
  for (let y = 100; y < 110; y++) for (let x = 5; x < 25; x++) second.set([2, 2, 2, 255], (y * w + x) * 4);
  const pictures = [first, second, second, picture()];
  const gif = createGif(w, h, paletteOf(pictures));
  pictures.forEach((p, n) => gif.frame(p, 100 + n * 10));
  const back = decode(gif.end());
  expect([back.width, back.height, back.frames.map((f) => f.ms)]).toEqual([w, h, [100, 110, 120, 130]]);
  back.frames.forEach((f, n) => expect(Buffer.from(f.rgb).equals(Buffer.from(pictures[n]!.filter((_, i) => i % 4 !== 3)))).toBe(true));
});

const player = (over: Partial<PlayerEvents> = {}): PlayerEvents => ({
  agent: "Jett", role: "Duelist", clutches: [], plants: [], results: ["won", "lost", null, "won"],
  kills: [{ round: 1, at: [0, 0], side: "attack", by: "enemy" }, { round: 1, at: [9, 9], side: "attack", by: "teammate" }, { round: 4, at: [500, 500], side: "attack", by: "enemy" }],
  deaths: [{ round: 2, at: [100, 100], side: "attack", traded: false, nearest: null }],
  rounds: [1, 2, 4].map((round) => ({ round, side: "attack" as const, won: round !== 2, hits: [0, 0, 0] as [number, number, number], dealt: 0, weapon: null, hitWho: 0, kills: 0 })),
  ...over,
});
const MINIMAP = { url: "x", xMultiplier: 0.00007, yMultiplier: -0.00007, xAdd: 0.8, yAdd: 0.57 };
const input = { map: "Ascent", agent: "KAY/O & <co>", mine: player(), minimap: MINIMAP, image: null };

test("the counts after each round: enemies only, a round without an outcome counts for nobody", () => {
  expect(countsOf(player())).toEqual([{ kills: 1, deaths: 0, won: 1, lost: 0 }, { kills: 1, deaths: 1, won: 1, lost: 1 }, { kills: 1, deaths: 1, won: 1, lost: 1 }, { kills: 2, deaths: 1, won: 2, lost: 1 }]);
});

test("a frame shows only what has happened by its round, and deaths have a shape of their own", () => {
  const marks = (i: number) => (movingSvg(input, i, 0).match(/<path|<circle cx="[^"]*" cy="[^"]*" r="(8|5.5)" fill="#a6e3a1"/g) ?? []).map((m) => m.slice(0, 5));
  expect([0, 1, 3].map(marks)).toEqual([["<circ"], ["<circ", "<path"], ["<circ", "<circ", "<path"]]);
  expect(movingSvg(input, 2, 0)).toContain(">Round 3<"); // away that round: no side
  expect(movingSvg(input, 3, 0)).toContain(">2–1<");
  expect(stillSvg(input)).toContain("KAY/O &amp; &lt;co&gt;");
});

test("the film: three frames a round, the last one held, small enough for any server", async () => {
  const gif = decode(await renderReplay(input));
  expect([gif.width, gif.height]).toEqual([REPLAY_SIZE.width, REPLAY_SIZE.height]);
  expect(gif.frames.map((f) => f.ms)).toEqual([130, 130, 180, 130, 130, 180, 130, 130, 180, 130, 130, 4000]);
  expect(Buffer.from(gif.frames[0]!.rgb).equals(Buffer.from(gif.frames.at(-1)!.rgb))).toBe(false);
  await expect(renderReplay({ ...input, mine: player({ results: [] }) })).rejects.toThrow();
}, 20_000);

// ---------- the button ----------

const MATCH = "aaaaaaaa-0000-0000-0000-000000000001";
function setup(render?: () => Promise<Uint8Array>) {
  const roster: Roster = {};
  turnOn(roster, "1", { kind: "member", puuid: "me" }, "Me_#1");
  turnOn(roster, "2", { kind: "member", puuid: "mate" }, "Mate#1");
  turnOff(roster, "3", { kind: "member", puuid: "quiet" }, "Quiet#1");
  const m: MatchEvents = { v: 1, matchId: MATCH, at: "", queue: "competitive", map: "Ascent", mapId: "map-1", players: { me: player(), mate: player({ agent: "Omen" }), quiet: player() } };
  const drawn: string[] = [];
  const x = createReplayCommands({
    roster: () => roster, userName: () => null, names: () => null, image: async () => null,
    events: { get: async (id: string) => (id === MATCH ? m : null) } as never,
    render: render ?? (async (i) => (drawn.push(i.agent), new Uint8Array([1]))),
  });
  const press = async (user: string, customId: string) => {
    const seen: { flags?: number; said: any; updated: boolean } = { said: undefined, updated: false };
    const i = { customId, user: { id: user }, deferReply: async (o?: { flags: number }) => void (seen.flags = o?.flags ?? 0), deferUpdate: async () => void (seen.updated = true), editReply: async (r: any) => ((seen.said = r), { url: "https://discord.example/1" }) };
    await (customId.startsWith("rp:") ? x.change(i as never) : x.open(i as never));
    return seen;
  };
  return { roster, drawn, press };
}
const labels = (said: any) => said.components.flatMap((r: any) => r.toJSON().components.map((c: any) => [c.label, Boolean(c.disabled)]));

test("▶ Replay: your own match if you were in it, for everyone to see, pinging nobody; pressed again it points there", async () => {
  const x = setup();
  const mine = await x.press("2", `rc:replay:${MATCH}`);
  expect(mine.flags).toBe(0);
  expect(mine.said.content).toBe("▶ **Mate** · Ascent · Omen");
  expect(mine.said.files[0].name).toBe("replay.gif");
  expect(mine.said.files[0].description).toBe("Mate · Ascent · Omen: kills 2, deaths 1, score 2–1.");
  expect(mine.said.allowedMentions).toEqual({ parse: [] });
  expect(labels(mine.said)).toEqual([["Me_", false], ["Mate", true]]); // never someone with recaps off
  const again = await x.press("1", `rc:replay:${MATCH}`);
  expect(again.flags).toBe(64);
  expect(again.said.content).toContain("https://discord.example/1");
  expect(x.drawn).toEqual(["Omen"]);
  const other = setup();
  expect((await other.press("99", `rc:replay:${MATCH}`)).said.content).toContain("Me\\_"); // someone who wasn't in it
});

test("the buttons under it change the film in the same post, each drawn once; not for someone who switched recaps off since", async () => {
  const x = setup();
  await x.press("1", `rc:replay:${MATCH}`);
  const mate = await x.press("99", `rp:${MATCH}:2`);
  expect(mate.updated).toBe(true);
  expect(mate.said.content).toContain("Mate");
  expect(mate.said.attachments).toEqual([]);
  await x.press("99", `rp:${MATCH}:1`);
  expect(x.drawn).toEqual(["Jett", "Omen"]);
  x.roster["2"]!.enabled = false;
  expect((await x.press("99", `rp:${MATCH}:2`)).said).toBeUndefined();
  expect((await x.press("99", `rp:${MATCH}:3`)).said).toBeUndefined();
});

test("no rounds kept, a second press while drawing, and a drawing that fails", async () => {
  const x = setup();
  expect((await x.press("1", "rc:replay:bbbbbbbb-0000")).said.content).toContain("no replay");
  let tries = 0;
  let finish = () => {};
  const y = setup(() => new Promise((resolve, reject) => { tries++; finish = () => (tries === 1 ? reject(new Error("no ink")) : resolve(new Uint8Array([1]))); }));
  const first = y.press("1", `rc:replay:${MATCH}`);
  await Bun.sleep(5);
  const meanwhile = await y.press("2", `rc:replay:${MATCH}`);
  expect([meanwhile.flags, meanwhile.said.content]).toEqual([64, "The replay is being drawn; it lands under the recap in a moment."]);
  finish();
  expect((await first).said.content).toContain("couldn't be drawn");
  const retry = y.press("1", `rc:replay:${MATCH}`);
  await Bun.sleep(5);
  finish();
  expect((await retry).said.files).toHaveLength(1);
});

test("the button stands only under recaps whose rounds are kept, and the row stays within Discord's five", () => {
  const ids = (replay?: boolean) => recapButtons(MATCH, replay).toJSON().components.map((c) => (c as { custom_id: string }).custom_id);
  expect(ids()).toHaveLength(4);
  expect(ids(true)[0]).toBe(`rc:replay:${MATCH}`);
  expect(ids(true)).toHaveLength(5);
});
