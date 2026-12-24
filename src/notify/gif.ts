// A small GIF writer for the replays: one palette for the whole film, and per frame only the
// rectangle that changed, with unchanged pixels left see-through. Frames go in one at a time, so a
// long film doesn't sit in memory as raw pixels.

/** Colours in steps of 4: enough for flat drawings, and few enough to look up in a table. */
const key = (r: number, g: number, b: number) => ((r >> 2) << 12) | ((g >> 2) << 6) | (b >> 2);
const colour = (k: number): [number, number, number] => [((k >> 12) & 63) * 4 + 2, ((k >> 6) & 63) * 4 + 2, (k & 63) * 4 + 2];
const apart = (a: number[], b: number[]) => ((a[0] as number) - (b[0] as number)) ** 2 + ((a[1] as number) - (b[1] as number)) ** 2 + ((a[2] as number) - (b[2] as number)) ** 2;

/** Up to 255 colours for these RGBA pictures: the most used first, kept apart from each other at first so rare ones get a place. */
export function paletteOf(pictures: Uint8Array[]): [number, number, number][] {
  const count = new Map<number, number>();
  for (const p of pictures) for (let i = 0; i < p.length; i += 4) {
    const k = key(p[i] as number, p[i + 1] as number, p[i + 2] as number);
    count.set(k, (count.get(k) ?? 0) + 1);
  }
  const order = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0]).map(([k]) => colour(k));
  const picked: [number, number, number][] = [];
  for (const gap of [900, 260, 90, 0])
    for (const c of order) {
      if (picked.length >= 255) return picked;
      if (picked.every((p) => apart(p, c) > gap)) picked.push(c);
    }
  return picked;
}

function lzw(pixels: Uint8Array): Uint8Array {
  const out: number[] = [];
  let bits = 0;
  let held = 0;
  let size = 9;
  const put = (code: number) => {
    bits |= code << held;
    held += size;
    while (held >= 8) {
      out.push(bits & 255);
      bits >>>= 8;
      held -= 8;
    }
  };
  let table = new Map<number, number>();
  let next = 258;
  put(256);
  let run = pixels[0] as number;
  for (let i = 1; i < pixels.length; i++) {
    const p = pixels[i] as number;
    const longer = (run << 8) | p;
    const known = table.get(longer);
    if (known !== undefined) {
      run = known;
      continue;
    }
    put(run);
    if (next < 4096) {
      if (next === 1 << size) size++;
      table.set(longer, next++);
    } else {
      put(256);
      table = new Map();
      next = 258;
      size = 9;
    }
    run = p;
  }
  put(run);
  put(257);
  if (held > 0) out.push(bits & 255);
  return Uint8Array.from(out);
}

export interface Gif {
  /** Adds an opaque RGBA picture, shown this long. */
  frame(rgba: Uint8Array, ms: number): void;
  /** The finished file. */
  end(): Uint8Array;
}

/** A GIF that plays over and over. */
export function createGif(width: number, height: number, palette: [number, number, number][]): Gif {
  const parts: Uint8Array[] = [];
  const u16 = (n: number) => [n & 255, (n >> 8) & 255];
  const add = (...bytes: number[]) => void parts.push(Uint8Array.from(bytes));
  parts.push(new TextEncoder().encode("GIF89a"));
  add(...u16(width), ...u16(height), 0xf7, 0, 0);
  add(...Array.from({ length: 256 }, (_, i) => palette[i] ?? [0, 0, 0]).flat());
  add(0x21, 0xff, 11, ...new TextEncoder().encode("NETSCAPE2.0"), 3, 1, 0, 0, 0);

  const nearest = new Int16Array(1 << 18).fill(-1);
  const indexOf = (k: number): number => {
    const known = nearest[k] as number;
    if (known >= 0) return known;
    const c = colour(k);
    let best = 0;
    palette.forEach((p, i) => {
      if (apart(p, c) < apart(palette[best] as number[], c)) best = i;
    });
    nearest[k] = best;
    return best;
  };
  let before: Uint8Array | null = null;

  return {
    frame(rgba, ms) {
      const now = new Uint8Array(width * height);
      let [left, top, right, bottom] = before ? [width, height, -1, -1] : [0, 0, width - 1, height - 1];
      for (let y = 0, i = 0; y < height; y++)
        for (let x = 0; x < width; x++, i++) {
          const p = indexOf(key(rgba[i * 4] as number, rgba[i * 4 + 1] as number, rgba[i * 4 + 2] as number));
          now[i] = p;
          if (before && before[i] !== p) {
            if (x < left) left = x;
            if (x > right) right = x;
            if (y < top) top = y;
            bottom = y;
          }
        }
      if (right < 0) [left, top, right, bottom] = [0, 0, 0, 0]; // nothing changed: one see-through pixel, for its time
      const w = right - left + 1;
      const h = bottom - top + 1;
      const cut = new Uint8Array(w * h);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = (y + top) * width + x + left;
          cut[y * w + x] = before && before[i] === now[i] ? 255 : (now[i] as number);
        }
      add(0x21, 0xf9, 4, 0x04 | (before ? 1 : 0), ...u16(Math.round(ms / 10)), 255, 0, 0x2c, ...u16(left), ...u16(top), ...u16(w), ...u16(h), 0, 8);
      const data = lzw(cut);
      for (let i = 0; i < data.length; i += 255) {
        const block = data.subarray(i, i + 255);
        add(block.length);
        parts.push(block);
      }
      add(0);
      before = now;
    },
    end() {
      add(0x3b);
      return new Uint8Array(Buffer.concat(parts));
    },
  };
}
