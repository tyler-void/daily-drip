// Storefront (E6) and the offers fallback (E7) (spec: Endpoints & headers, Data mapping).

import type { Http } from "../http.ts";
import { parseRetryAfter, RateLimitedError, type Session, UnexpectedResponseError } from "./auth.ts";

export const VP = "85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741";
// base64 of the platform JSON, tab-indented with \r\n (spec: 4 game headers).
export const CLIENT_PLATFORM =
  "ew0KCSJwbGF0Zm9ybVR5cGUiOiAiUEMiLA0KCSJwbGF0Zm9ybU9TIjogIldpbmRvd3MiLA0KCSJwbGF0Zm9ybU9TVmVyc2lvbiI6ICIxMC4wLjE5MDQyLjEuMjU2LjY0Yml0IiwNCgkicGxhdGZvcm1DaGlwc2V0IjogIlVua25vd24iDQp9";

/** E6 rejected the token. Reauth once and retry; a second time ends the run (never "cookie dead"). */
export class BadClaimsError extends Error {
  name = "BadClaimsError";
}

/** Riot maintenance (SkinPeek's isMaintenance). Skip; retry in 30 min. */
export class MaintenanceError extends Error {
  name = "MaintenanceError";
}

export interface Storefront {
  /** Skin-level UUIDs of the daily offers. */
  offers: string[];
  remainingSeconds: number;
  /** Offer ID -> VP, from SingleItemStoreOffers. */
  prices: Record<string, number>;
  /** The Night Market while it runs (BonusStore), else null or absent. */
  night?: NightMarket | null;
}

export interface NightMarket {
  offers: { levelUuid: string; vp: number | null; discountedVp: number | null; percent: number | null }[];
  remainingSeconds: number;
}

/** Owned-items item type for skins (skin levels), as in store offers' rewards (valapidocs "Owned Items"). */
export const SKIN_ITEM_TYPE = "e7c63390-eda7-46e0-bb7a-a6abdacd2433";
export const ownedUrl = (session: Session, itemType = SKIN_ITEM_TYPE) => `https://pd.${session.shard}.a.pvp.net/store/v1/entitlements/${session.puuid}/${itemType}`;

export const storefrontUrl = (session: Session) => `https://pd.${session.shard}.a.pvp.net/store/v3/storefront/${session.puuid}`;
export const offersUrl = (session: Session) => `https://pd.${session.shard}.a.pvp.net/store/v1/offers/`;

export function gameHeaders(session: Session, clientVersion: string): Record<string, string> {
  return {
    Authorization: `Bearer ${session.accessToken}`,
    "X-Riot-Entitlements-JWT": session.entitlementsToken,
    "X-Riot-ClientVersion": clientVersion,
    "X-Riot-ClientPlatform": CLIENT_PLATFORM,
  };
}

export async function fetchStorefront(http: Http, session: Session, clientVersion: string): Promise<Storefront> {
  const res = await http.request(storefrontUrl(session), {
    method: "POST",
    headers: { ...gameHeaders(session, clientVersion), "Content-Type": "application/json" },
    body: "{}",
  });
  if (res.status === 429) throw new RateLimitedError("E6 storefront", parseRetryAfter(res.headers.get("retry-after")));
  return parseStorefront(res.status, await readJsonObject(res));
}

/** Read an E6 answer: the daily offers, or the error the spec's table names. */
export function parseStorefront(status: number, body: Record<string, unknown> | null): Storefront {
  const errorCode = typeof body?.errorCode === "string" ? body.errorCode : null;
  if (errorCode === "BAD_CLAIMS") throw new BadClaimsError("E6 storefront: BAD_CLAIMS");
  if (errorCode === "SCHEDULED_DOWNTIME") throw new MaintenanceError("E6 storefront: SCHEDULED_DOWNTIME (maintenance)");
  if (status !== 200 || !body) throw new UnexpectedResponseError(`E6 storefront returned ${status}${errorCode ? ` ${errorCode}` : ""}`);

  const panel = body.SkinsPanelLayout as Record<string, unknown> | undefined;
  const offers = panel?.SingleItemOffers;
  const remainingSeconds = panel?.SingleItemOffersRemainingDurationInSeconds;
  if (!Array.isArray(offers) || !offers.every((o) => typeof o === "string") || typeof remainingSeconds !== "number") {
    throw new UnexpectedResponseError("E6 storefront: no SkinsPanelLayout.SingleItemOffers");
  }

  const prices: Record<string, number> = {};
  const storeOffers = Array.isArray(panel?.SingleItemStoreOffers) ? panel.SingleItemStoreOffers : [];
  for (const offer of storeOffers as Array<{ OfferID?: unknown; Cost?: Record<string, unknown> }>) {
    const vp = offer?.Cost?.[VP];
    if (typeof offer?.OfferID === "string" && typeof vp === "number") prices[offer.OfferID] = vp;
  }
  return { offers: offers as string[], remainingSeconds, prices, night: parseNight(body.BonusStore) };
}

/** BonusStore: each offer's skin level, full and discounted VP, and the percent off. Null when absent. */
export function parseNight(raw: unknown): NightMarket | null {
  const store = raw as { BonusStoreOffers?: unknown; BonusStoreRemainingDurationInSeconds?: unknown } | null | undefined;
  if (!store || !Array.isArray(store.BonusStoreOffers) || typeof store.BonusStoreRemainingDurationInSeconds !== "number") return null;
  const offers: NightMarket["offers"] = [];
  for (const o of store.BonusStoreOffers as Array<Record<string, unknown>>) {
    const offer = o?.Offer as { OfferID?: unknown; Cost?: Record<string, unknown>; Rewards?: Array<{ ItemID?: unknown }> } | undefined;
    const levelUuid = typeof offer?.Rewards?.[0]?.ItemID === "string" ? (offer.Rewards[0].ItemID as string) : typeof offer?.OfferID === "string" ? offer.OfferID : null;
    if (!levelUuid) continue;
    const vp = offer?.Cost?.[VP];
    const discounted = (o.DiscountCosts as Record<string, unknown> | undefined)?.[VP];
    offers.push({ levelUuid, vp: typeof vp === "number" ? vp : null, discountedVp: typeof discounted === "number" ? discounted : null, percent: typeof o.DiscountPercent === "number" ? o.DiscountPercent : null });
  }
  return offers.length ? { offers, remainingSeconds: store.BonusStoreRemainingDurationInSeconds } : null;
}

/** Owned skin levels (owned-items, same headers as the storefront). */
export async function fetchOwnedSkins(http: Http, session: Session, clientVersion: string): Promise<string[]> {
  const res = await http.request(ownedUrl(session), { headers: gameHeaders(session, clientVersion) });
  if (res.status === 429) throw new RateLimitedError("owned items", parseRetryAfter(res.headers.get("retry-after")));
  const body = await readJsonObject(res);
  if (res.status !== 200 || !body) throw new UnexpectedResponseError(`owned items returned ${res.status}`);
  return parseOwned(body);
}

/** The ItemIDs of an owned-items answer, whichever of its two documented shapes it has. */
export function parseOwned(body: Record<string, unknown>): string[] {
  const flat = Array.isArray(body.Entitlements) ? (body.Entitlements as Array<{ ItemID?: unknown }>) : [];
  const byType = Array.isArray(body.EntitlementsByTypes) ? (body.EntitlementsByTypes as Array<{ Entitlements?: Array<{ ItemID?: unknown }> }>).flatMap((t) => t.Entitlements ?? []) : [];
  return [...new Set([...flat, ...byType].flatMap((e) => (typeof e?.ItemID === "string" ? [e.ItemID.toLowerCase()] : [])))];
}

/** Owned-items item type for agents. The five starting agents are free and may be missing from it. */
export const AGENT_ITEM_TYPE = "01bb38e1-da47-4e6a-9b3d-945fe4655707";

/** Owned agents' UUIDs (owned-items with the agent item type). */
export async function fetchOwnedAgents(http: Http, session: Session, clientVersion: string): Promise<string[]> {
  const res = await http.request(ownedUrl(session, AGENT_ITEM_TYPE), { headers: gameHeaders(session, clientVersion) });
  if (res.status === 429) throw new RateLimitedError("owned agents", parseRetryAfter(res.headers.get("retry-after")));
  const body = await readJsonObject(res);
  if (res.status !== 200 || !body) throw new UnexpectedResponseError(`owned agents returned ${res.status}`);
  return parseOwned(body);
}

/** An agent's mastery (Patch 13.06): its level this Act, last Act and over its lifetime; absent levels are null. */
export interface AgentMastery {
  act: number | null;
  prevAct: number | null;
  life: number | null;
}

/** Mastery levels by agent UUID (lowercase), from the "bloomline" answer. Undocumented by Riot; the community
 *  decoded it (techchrism/valorant-api-docs issue #71): each Bonsai is an agent (BonsaiID = the agent's UUID),
 *  Flourish.ShortLevel is this Act's level (missing if not played this Act), PreviousShortLevel last Act's,
 *  LongLevel the lifetime level. Flourish.Points is not used: it doesn't track the levels consistently. */
export function parseMastery(body: Record<string, unknown>): Record<string, AgentMastery> {
  const out: Record<string, AgentMastery> = {};
  const level = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 && v < 1000 ? v : null);
  for (const b of Array.isArray(body.Bonsais) ? (body.Bonsais as Array<Record<string, unknown>>) : []) {
    if (typeof b?.BonsaiID !== "string") continue;
    const f = (b.Flourish ?? {}) as Record<string, unknown>;
    const m = { act: level(f.ShortLevel), prevAct: level(f.PreviousShortLevel), life: level(f.LongLevel) };
    if (m.act !== null || m.prevAct !== null || m.life !== null) out[b.BonsaiID.toLowerCase()] = m;
  }
  return out;
}

export const masteryUrl = (session: Session) => `https://pd.${session.shard}.a.pvp.net/bloomline/v0/players/${session.puuid}`;

/** The player's agent mastery levels, by agent UUID. */
export async function fetchMastery(http: Http, session: Session, clientVersion: string): Promise<Record<string, AgentMastery>> {
  const res = await http.request(masteryUrl(session), { headers: gameHeaders(session, clientVersion) });
  if (res.status === 429) throw new RateLimitedError("agent mastery", parseRetryAfter(res.headers.get("retry-after")));
  const body = await readJsonObject(res);
  if (res.status !== 200 || !body) throw new UnexpectedResponseError(`agent mastery returned ${res.status}`);
  return parseMastery(body);
}

/** E7: every offer's price. Only needed if E6 stops carrying prices. */
export async function fetchOfferPrices(http: Http, session: Session, clientVersion: string): Promise<Record<string, number>> {
  const res = await http.request(offersUrl(session), { headers: gameHeaders(session, clientVersion) });
  if (res.status === 429) throw new RateLimitedError("E7 offers", parseRetryAfter(res.headers.get("retry-after")));
  const body = await readJsonObject(res);
  if (res.status !== 200 || !body || !Array.isArray(body.Offers)) throw new UnexpectedResponseError(`E7 offers returned ${res.status}`);
  const prices: Record<string, number> = {};
  for (const offer of body.Offers as Array<{ OfferID?: unknown; Cost?: Record<string, unknown> }>) {
    const vp = offer?.Cost?.[VP];
    if (typeof offer?.OfferID === "string" && typeof vp === "number") prices[offer.OfferID] = vp;
  }
  return prices;
}

async function readJsonObject(res: Response): Promise<Record<string, unknown> | null> {
  try {
    const body: unknown = await res.json();
    return typeof body === "object" && body !== null ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
