// The wishlist web page: live search over every store skin, with pictures, at WEB_URL (on the
// owner's server, a Cloudflare tunnel route). Web-standard Request and Response only; src/http.ts
// runs it.
//
// Nobody signs in. ♥ Wishlist in /drip hands each member a private link: a token signed with a key
// derived from TOKEN_KEY, good for 10 minutes and once. It sits after "#", which browsers never send,
// so it stays out of server and proxy logs; the page trades it for a 14-day session token kept in the
// browser. Every API call carries that token; the server checks the signature and the expiry.

import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Catalog } from "./catalog.ts";
import type { UserShop } from "./commands.ts";
import { type MatchRow, publicRow } from "./matchLog.ts";
import type { ShopSnapshot } from "./shop.ts";
import { agentBoard } from "./agents.ts";
import type { Flick } from "./flick.ts";
import type { HelpPage } from "./help.ts";
import { log } from "./log.ts";
import { S, type Strings } from "./strings.ts";
import { addEntry, MAX_ENTRIES, removeEntry } from "./wishlist.ts";

export const LINK_TTL_MS = 10 * 60_000;
export const SESSION_TTL_MS = 14 * 24 * 3_600_000;
/** How long the agents page waits before fetching a shop again for a missing owned-agents list. */
export const AGENT_RETRY_MS = 30 * 60_000;

export interface WebDeps {
  /** The page's public address, e.g. https://drip.example.com (no trailing slash). */
  baseUrl: string;
  /** The signing key (32 bytes). */
  key: Uint8Array;
  catalog: () => Catalog | null;
  /** The user's shop and wishlist; null if they haven't linked. */
  shopFor: (userId: string) => UserShop | null;
  /** This shop's snapshot if fetched since the last reset (offers, night market, owned skins). */
  snapshotOf: (shop: UserShop) => ShopSnapshot | null;
  /** Every linked person's live shop, for the shops page (only shown to signed-in members). */
  shops: () => { userId: string; name: string | null; snapshot: ShopSnapshot }[];
  /** The match log, for the stats page. */
  matches: () => Promise<MatchRow[]>;
  /** This Discord user's Riot PUUID, for their own numbers on the agents page. */
  puuidOf?: (userId: string) => string | null;
  /** Recap settings: this person's state, and the panel's actions by name. */
  /** How it works, for the settings page (src/help.ts helpPage). */
  help?: (userId: string) => HelpPage;
  /** The countdown box's reaction game: each player's best round today and the crew's. */
  flick?: Flick;
  settings: {
    get: (userId: string) => { recap: { enabled: boolean; trigger: string; tier: string } | null; recapsOn: boolean; dead: boolean };
    act: (userId: string, action: "on" | "off" | "presence" | "poll" | "leave") => Promise<string>;
  };
  /** Folder with index.html and app.js. */
  webDir: string;
  fontDir: string;
  now?: () => number;
  fetch?: typeof fetch;
  /** Each picture's own colours (src/palette.ts), when worked out. */
  palette?: (url: string | null) => string[] | undefined;
  paletteVersion?: () => number;
}

/** A store skin as the page gets it: short keys, about 1,400 of them. */
export interface WebSkin {
  /** Name. */
  n: string;
  /** Gun. */
  w: string;
  /** Skin line, or null. */
  l: string | null;
  /** Rarity name, or null. */
  r: string | null;
  /** Rarity colour "rrggbb", or null. */
  c: string | null;
  /** Picture URL (valorant-api's media host), or null. */
  i: string | null;
  /** The picture's own colours ("rrggbb", strongest first), once worked out. */
  p?: string[];
  /** 1 when Riot has a preview video for the skin (the stage lays out around it). */
  v?: 1;
}

const MEDIA = "https://media.valorant-api.com/";
/** Riot's skin preview videos. */
const VIDEO = "https://valorant.dyn.riotcdn.net/";
const FONT_FILE = /^\/fonts\/(BricolageGrotesque-ExtraBold|Geist-Regular|Geist-Medium|Geist-SemiBold|GeistMono-Regular|GeistMono-SemiBold)\.ttf$/;

/** The page's words, from the strings table (so the lines file can translate them). */
const PAGE_STRINGS = [
  "actTitle", "actSearch", "actNoMatch", "actWatch", "actWatchCount", "actFull", "actLoading", "actOutside", "actExpired",
  "actFailed", "actResults", "actMoreResults", "actToday", "actNoToday", "actReset", "actHours", "actMinutes", "actSeconds", "actResetLeft", "actSuggest", "actRarest", "actRemove", "wishInShop", "actAdded",
  "actRemoved", "actNotLinked", "actRecapsOff",
  "actResetting", "statsColN", "statsColWin", "statsColAcs", "chartNow", "chartRun", "chartViewNow", "chartViewRun", "chartWin", "chartLoss", "chartDraw", "chartRail", "chartLabel", "chartKeys", "flickPlay", "flickWait", "flickEarly", "flickRound", "flickResult", "flickBest", "flickCrew",
  "stagePlay", "stageSize", "stageSound", "stageMute",
  "stageAdd", "stageOn", "stageInShops", "stageYou", "stageOwned", "stageLevels", "stageLevel", "stageBase", "stageNoVideo", "stageClose", "pagePrev", "pageNext",
  "navWishlist", "navCollection", "navShops", "navStats", "navAgents", "navSettings", "agTitle", "agTop", "agOwned", "agOwnedGuess", "agGames", "agAct", "agLifetime", "agMasteryTitle", "agWin", "agKd", "agAcs", "agHs", "agAdr", "agKills", "agAssists", "agWins", "agBestMap", "agForm", "agNoGames", "agFlex", "agDrag", "colTitle", "colOwned", "colNone", "colOwnedMark", "shopsTitle", "shopsNone", "shopsYou", "nightTitle", "nightLeft", "statsTitle", "statsNone", "statsEveryone", "statsMatches", "statsWin", "statsAcs", "statsKd", "statsHs", "statsAcsChart", "statsAgents", "statsMaps", "setTitle", "setRecaps", "setRecapsHint", "setOn", "setOff", "setTrigger", "setPresence", "setPoll", "setLeave", "setNotOnRoster", "setKeepOut", "setOffHint", "setJoin", "setDead", "setLinked",
] as const satisfies readonly (keyof Strings)[];

/** No scripts or connections but our own; pictures from valorant-api; never framed. */
const SECURITY_HEADERS = {
  "content-security-policy": `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: ${MEDIA}; media-src ${VIDEO}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

/** The signing key for web links, derived from TOKEN_KEY so the two never share a key. */
export function webKey(tokenKey: string): Uint8Array {
  return createHmac("sha256", Buffer.from(tokenKey.trim(), "base64")).update("daily-drip web links v1").digest();
}

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const sign = (key: Uint8Array, payload: string) => b64(createHmac("sha256", key).update(payload).digest());

/** "l" (a link, once) or "s" (a session): kind.user.expires.nonce.signature. */
export function makeToken(key: Uint8Array, kind: "l" | "s", userId: string, expires: number): string {
  const payload = `${kind}.${userId}.${expires}.${b64(randomBytes(12))}`;
  return `${payload}.${sign(key, payload)}`;
}

/** The token's user and nonce if it is this kind, correctly signed and not expired. */
export function readToken(key: Uint8Array, kind: "l" | "s", token: string, now: number): { userId: string; nonce: string; expires: number } | null {
  const m = /^([ls])\.(\d{17,20})\.(\d{13})\.([\w-]{16})\.([\w-]{43})$/.exec(token);
  if (!m || m[1] !== kind) return null;
  const want = Buffer.from(sign(key, `${m[1]}.${m[2]}.${m[3]}.${m[4]}`));
  const got = Buffer.from(m[5] as string);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  const expires = Number(m[3]);
  return expires > now ? { userId: m[2] as string, nonce: m[4] as string, expires } : null;
}

/** One skin for the stage: its levels with what each adds and its preview video. Null when unknown. Pure. */
export function skinDetail(catalog: Catalog | null, name: string) {
  const levels = Object.values(catalog?.skins ?? {})
    .filter((s) => s.name.toLowerCase() === name.toLowerCase())
    .sort((a, b) => a.level - b.level);
  const base = levels.find((s) => s.level === 1) ?? levels[0];
  if (!base) return null;
  const video = (u: string | null) => (u?.startsWith(VIDEO) ? u : null);
  return {
    name: base.name,
    video: video(base.video),
    levels: levels.map((s) => ({ level: s.level, item: s.levelItem, video: video(s.levelVideo) })),
  };
}

/** Store skins for the page: the base level the shop sells, with line, rarity and picture. Pure. */
export function webSkins(catalog: Catalog | null, palette?: (url: string | null) => string[] | undefined): WebSkin[] {
  const out = new Map<string, WebSkin>();
  for (const s of Object.values(catalog?.skins ?? {})) {
    if (s.level !== 1 || !s.tier || out.has(s.name)) continue;
    const tier = catalog?.tiers[s.tier];
    const i = s.icon?.startsWith(MEDIA) ? s.icon : null;
    const p = palette?.(i);
    out.set(s.name, { n: s.name, w: s.weapon, l: s.collection, r: tier?.name ?? null, c: tier?.color ?? null, i, ...(p?.length ? { p } : {}), ...(s.video?.startsWith(VIDEO) ? { v: 1 as const } : {}) });
  }
  return [...out.values()].sort((a, b) => a.n.localeCompare(b.n));
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...SECURITY_HEADERS } });

export interface Web {
  handle(req: Request): Promise<Response>;
  /** A fresh private link to the page for this Discord user. */
  linkFor(userId: string): string;
}

export function createWeb(deps: WebDeps): Web {
  const now = deps.now ?? Date.now;
  /** Link nonces already traded for a session, until they expire anyway. */
  const used = new Map<string, number>();
  const agentRetry = new Map<string, number>();
  let skinsCache: { catalog: Catalog | null; version: number; body: string; hash: string } | null = null;
  /** The skin list, rebuilt when the catalog or the colours change; its hash versions its address. */
  const skinList = () => {
    const catalog = deps.catalog();
    const version = deps.paletteVersion?.() ?? 0;
    if (skinsCache?.catalog !== catalog || skinsCache.version !== version) {
      const body = JSON.stringify(webSkins(catalog, deps.palette));
      skinsCache = { catalog, version, body, hash: createHash("sha256").update(body).digest("hex").slice(0, 12) };
    }
    return skinsCache;
  };
  const fetchFn = deps.fetch ?? fetch;
  /** A video's download size from Riot's CDN headers, asked once per URL. */
  const sizes = new Map<string, Promise<number | null>>();
  const videoBytes = (url: string | null): Promise<number | null> => {
    if (!url) return Promise.resolve(null);
    let found = sizes.get(url);
    if (!found) {
      found = fetchFn(url, { method: "HEAD", signal: AbortSignal.timeout(5000) })
        .then((r) => (r.ok ? Number(r.headers.get("content-length")) || null : null))
        .catch(() => null);
      if (sizes.size > 2000) sizes.clear();
      sizes.set(url, found);
    }
    return found;
  };

  function userOf(req: Request): string | null {
    const token = /^Bearer (\S{60,120})$/.exec(req.headers.get("authorization") ?? "")?.[1];
    return token ? (readToken(deps.key, "s", token, now())?.userId ?? null) : null;
  }

  const slim = (o: ShopSnapshot["offers"][number]) => ({ name: o.name, vp: o.vp });
  const state = (shop: UserShop) => {
    const snap = deps.snapshotOf(shop);
    return {
      entries: shop.getWishlist(),
      today: (snap?.offers ?? []).map((o) => o.name),
      offers: (snap?.offers ?? []).map(slim),
      expiresAt: snap?.expiresAt ?? null,
      night: snap?.night && Date.parse(snap.night.expiresAt) > now() ? { expiresAt: snap.night.expiresAt, offers: snap.night.offers.map((o) => ({ ...slim(o), discountedVp: o.discountedVp, percent: o.percent })) } : null,
      owned: snap?.owned ?? null,
      max: MAX_ENTRIES,
      // The skin list's version: its address changes whenever its content does, so it can be cached for good.
      skins: skinList().hash,
    };
  };

  async function file(path: string, type: string, cache: string): Promise<Response> {
    const body = await readFile(path).catch(() => null);
    return body ? new Response(body, { headers: { "content-type": type, "cache-control": cache, ...SECURITY_HEADERS } }) : new Response("not found", { status: 404 });
  }

  async function handle(req: Request): Promise<Response> {
    const path = new URL(req.url).pathname;
    try {
      if (req.method === "GET" && (path === "/" || path === "/index.html")) {
        // The script's address carries a fingerprint of its contents: proxies (Cloudflare gives .js
        // files a 4-hour browser cache, whatever we send) can then never pair a new page with an old script.
        const [html, js] = await Promise.all([readFile(join(deps.webDir, "index.html"), "utf8"), readFile(join(deps.webDir, "app.js"))]);
        const v = createHash("sha256").update(js).digest("hex").slice(0, 12);
        return new Response(html.replace('src="/app.js"', `src="/app.js?v=${v}"`), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache", ...SECURITY_HEADERS } });
      }
      if (req.method === "GET" && path === "/aura-worker.js") return await file(join(deps.webDir, "aura-worker.js"), "text/javascript; charset=utf-8", "no-cache");
      if (req.method === "GET" && path === "/stats-chart.js") return await file(join(deps.webDir, "stats-chart.js"), "text/javascript; charset=utf-8", "no-cache");
      if (req.method === "GET" && path === "/rogue-worker.js") return await file(join(deps.webDir, "rogue-worker.js"), "text/javascript; charset=utf-8", "no-cache");
      if (req.method === "GET" && path === "/app.js") {
        const versioned = new URL(req.url).searchParams.has("v");
        return await file(join(deps.webDir, "app.js"), "text/javascript; charset=utf-8", versioned ? "public, max-age=31536000, immutable" : "no-cache");
      }
      if (req.method === "GET" && (path === "/logo.png" || path === "/favicon.png")) return await file(join(deps.webDir, path.slice(1)), "image/png", "public, max-age=86400");
      if (req.method === "GET" && FONT_FILE.test(path)) return await file(join(deps.fontDir, path.slice("/fonts/".length)), "font/ttf", "public, max-age=2592000, immutable");
      if (req.method === "GET" && path === "/api/strings") return json(Object.fromEntries(PAGE_STRINGS.map((k) => [k, S()[k]])));
      if (req.method === "POST" && path === "/api/session") {
        const body = (await req.json().catch(() => null)) as { link?: unknown } | null;
        const link = typeof body?.link === "string" ? readToken(deps.key, "l", body.link, now()) : null;
        if (!link || used.has(link.nonce)) return json({ error: "expired", message: S().actExpired }, 401);
        for (const [nonce, until] of used) if (until <= now()) used.delete(nonce);
        used.set(link.nonce, link.expires);
        return json({ session: makeToken(deps.key, "s", link.userId, now() + SESSION_TTL_MS) });
      }
      if (path.startsWith("/api/")) {
        const userId = userOf(req);
        if (!userId) return json({ error: "expired", message: S().actExpired }, 401);
        if (path === "/api/skins" && req.method === "GET") {
          const list = skinList();
          const versioned = new URL(req.url).searchParams.get("v") === list.hash;
          return new Response(list.body, { headers: { "content-type": "application/json; charset=utf-8", "cache-control": versioned ? "private, max-age=31536000, immutable" : "no-cache", ...SECURITY_HEADERS } });
        }
        if (path === "/api/skin" && req.method === "GET") {
          const name = new URL(req.url).searchParams.get("name") ?? "";
          const detail = skinDetail(deps.catalog(), name.slice(0, 80));
          if (!detail) return json({ error: "unknown skin" }, 404);
          // Who has it in today's shop, by first name only.
          const today = deps.shops().filter((s) => s.snapshot.offers.some((o) => o.name.toLowerCase() === detail.name.toLowerCase()));
          const levels = await Promise.all(detail.levels.map(async (l) => ({ ...l, bytes: await videoBytes(l.video) })));
          return json({ ...detail, levels, bytes: await videoBytes(detail.video), inShops: today.map((s) => (s.userId === userId ? null : (s.name?.split("#")[0] ?? "?"))) });
        }
        const shop = deps.shopFor(userId);
        if (!shop) return json({ error: "not linked", message: S().actNotLinked }, 403);
        if (path === "/api/wishlist" && req.method === "GET") return json(state(shop));
        if (path === "/api/shops" && req.method === "GET") {
          return json(deps.shops().map((s) => ({ name: s.name?.split("#")[0] ?? null, self: s.userId === userId, expiresAt: s.snapshot.expiresAt, offers: s.snapshot.offers.map(slim) })));
        }
        if (path === "/api/stats" && req.method === "GET") return json((await deps.matches()).map(publicRow));
        if (path === "/api/agents" && req.method === "GET") {
          let snap = deps.snapshotOf(shop);
          // A snapshot without the owned-agents list or the mastery levels (fetched by an older bot, or Riot
          // failing at the reset): fetch this person's shop again rather than guess, at most once every 30
          // minutes each. It posts nothing.
          if ((!snap?.agents || !snap?.mastery) && now() - (agentRetry.get(userId) ?? Number.NEGATIVE_INFINITY) >= AGENT_RETRY_MS) {
            agentRetry.set(userId, now());
            snap = (await shop.runShop().catch(() => null)) ?? deps.snapshotOf(shop);
          }
          return json(agentBoard(deps.catalog()?.names, snap?.agents, await deps.matches(), deps.puuidOf?.(userId) ?? null, snap?.mastery));
        }
        if (path === "/api/settings" && req.method === "GET") return json(deps.settings.get(userId));
        if (path === "/api/help" && req.method === "GET") return deps.help ? json(deps.help(userId)) : new Response("not found", { status: 404 });
        if (path === "/api/flick" && deps.flick) {
          if (req.method === "GET") return json(deps.flick.view(userId));
          if (req.method === "POST") {
            const body = (await req.json().catch(() => null)) as { ms?: unknown } | null;
            const view = deps.flick.submit(userId, body?.ms);
            return view ? json(view) : json({ error: "refused" }, 400);
          }
        }
        if (path === "/api/settings" && req.method === "POST") {
          const body = (await req.json().catch(() => null)) as { action?: unknown } | null;
          const action = body?.action;
          if (action !== "on" && action !== "off" && action !== "presence" && action !== "poll" && action !== "leave") return json({ error: "unknown action" }, 400);
          const message = await deps.settings.act(userId, action);
          return json({ ...deps.settings.get(userId), message });
        }
        if (path === "/api/wishlist" && req.method === "POST") {
          const body = (await req.json().catch(() => null)) as { add?: unknown; remove?: unknown } | null;
          const add = typeof body?.add === "string" ? body.add : null;
          const remove = typeof body?.remove === "string" ? body.remove : null;
          if (!add && !remove) return json({ error: "nothing to do" }, 400);
          const change = add ? addEntry(shop.getWishlist(), add) : removeEntry(shop.getWishlist(), remove as string);
          if (!change.ok) return json({ ...state(shop), error: change.reason }, 409);
          await shop.setWishlist(change.entries);
          return json(state(shop));
        }
      }
      return new Response("not found", { status: 404 });
    } catch (err) {
      log.warn("web request failed", { path, error: err });
      return json({ error: "server error" }, 500);
    }
  }

  return {
    handle,
    linkFor: (userId) => `${deps.baseUrl}/#${makeToken(deps.key, "l", userId, now() + LINK_TTL_MS)}`,
  };
}
