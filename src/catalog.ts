// Game version (E5) and the skin catalog (E8, E9) from valorant-api.com (spec: Data mapping).
// The catalog is cached in data/catalog.json per game version. It is kept apart from
// state.json because it is about 0.5 MB and changes only after a game patch, while
// state.json is rewritten on every cookie rotation.

import { readFile } from "node:fs/promises";
import { writeFileAtomic } from "./files.ts";
import { type Http, NetworkError } from "./http.ts";
import { type FandomTitles, resolveFandomTitles } from "./links.ts";
import { log } from "./log.ts";
import { UnexpectedResponseError } from "./riot/auth.ts";

export const VERSION_URL = "https://valorant-api.com/v1/version";
export const WEAPONS_URL = "https://valorant-api.com/v1/weapons";
export const TIERS_URL = "https://valorant-api.com/v1/contenttiers";
export const THEMES_URL = "https://valorant-api.com/v1/themes";
export const MAPS_URL = "https://valorant-api.com/v1/maps";
export const AGENTS_URL = "https://valorant-api.com/v1/agents?isPlayableCharacter=true";
export const RANKS_URL = "https://valorant-api.com/v1/competitivetiers";
export const DEFAULT_CATALOG_FILE = "data/catalog.json";
/** Bump when the cached shape changes, so an older catalog.json is fetched again. */
export const CATALOG_SCHEMA = 12;

export interface GameVersion {
  version: string;
  riotClientVersion: string;
  riotClientBuild: string;
}

export interface CatalogSkin {
  name: string;
  /** The gun's name, e.g. "Vandal"; "Melee" for knives. */
  weapon: string;
  icon: string | null;
  tier: string | null;
  /** The collection (valorant-api.com theme), e.g. "Reaver"; null when unknown. */
  collection: string | null;
  /** Riot's preview video of the skin's fully upgraded level (the last level that has one). */
  video: string | null;
  /** This level's number, 1 for the base level the shop sells. */
  level: number;
  /** What this level adds, e.g. "VFX" or "Kill banner"; null for level 1. */
  levelItem: string | null;
  /** This level's own preview video, for /preview with a level. */
  levelVideo: string | null;
}

/** Names for match recaps (Match Recap Spec: formulas table). */
export interface CatalogNames {
  /** By Riot's map path ("/Game/Maps/Ascent/Ascent") and by lowercase UUID (HenrikDev's map.id). */
  maps: Record<string, string>;
  /** By lowercase agent UUID (characterId). */
  agents: Record<string, string>;
  /** By competitiveTier number, from the newest episode's table: "Gold 2", "Unranked". */
  ranks: Record<string, string>;
  /** Agent icon URL by lowercase agent UUID, for the recap card. */
  agentIcons?: Record<string, string>;
  /** Map splash URL, keyed like `maps`, for the recap card's backdrop. */
  mapArt?: Record<string, string>;
  /** Each map's minimap and how game coordinates fall on it (0 to 1 across the image), keyed like `maps`. */
  minimaps?: Record<string, Minimap>;
  /** Weapon name by lowercase weapon UUID (Riot's match data names guns by UUID). */
  weapons?: Record<string, string>;
  /** Each agent's ability names by slot (grenade C, ability1 Q, ability2 E = signature, ultimate X), by lowercase agent UUID. */
  abilities?: Record<string, Partial<Record<AbilitySlot, string>>>;
  /** Each agent's role and backdrop colours (valorant-api's gradient, "rrggbb"), by lowercase agent UUID. */
  agentLooks?: Record<string, { role: string | null; roleIcon: string | null; colors: string[] }>;
}

export interface Minimap {
  url: string;
  xMultiplier: number;
  yMultiplier: number;
  xAdd: number;
  yAdd: number;
  /** The map's named places, in game coordinates: "B Boba". */
  places?: { name: string; at: [number, number] }[];
}

export type AbilitySlot = "grenade" | "ability1" | "ability2" | "ultimate";
const SLOTS: Record<string, AbilitySlot> = { Grenade: "grenade", Ability1: "ability1", Ability2: "ability2", Ultimate: "ultimate" };

/** A store skin for /wishlist autocomplete. */
export interface StoreSkin {
  name: string;
  weapon: string;
}

export interface CatalogTier {
  name: string;
  /** "rrggbb", from highlightColor without its alpha. */
  color: string;
}

export interface Catalog {
  schema: number;
  gameVersion: GameVersion;
  fetchedAt: string;
  /** Keyed by skin-level UUID: the storefront's offer IDs are level UUIDs. */
  skins: Record<string, CatalogSkin>;
  tiers: Record<string, CatalogTier>;
  /** E7 prices (offer ID -> VP), only filled if the storefront ever stops carrying prices. */
  prices: Record<string, number> | null;
  /** Which collections have a Fandom page (src/links.ts); null if that check failed. */
  fandom: FandomTitles | null;
  /** Map, agent and rank names for match recaps; null if fetching them failed. */
  names?: CatalogNames | null;
  /**
   * The themes or the Fandom check failed while building this catalog, so it lacks collections or
   * Fandom pages. It is used, but rebuilt on the next run instead of being kept for the whole version.
   */
  incomplete?: boolean;
}

export async function fetchGameVersion(http: Http): Promise<GameVersion> {
  const body = await getJson(http, VERSION_URL, "E5 version");
  const data = (body.data ?? {}) as Record<string, unknown>;
  const { version, riotClientVersion, riotClientBuild } = data;
  if (typeof version !== "string" || typeof riotClientVersion !== "string" || typeof riotClientBuild !== "string") {
    throw new UnexpectedResponseError("E5 version: missing version fields");
  }
  return { version, riotClientVersion, riotClientBuild };
}

/** E5, or the cached catalog's version while valorant-api.com is down. */
export async function resolveGameVersion(http: Http, cached: Catalog | null): Promise<GameVersion> {
  try {
    return await fetchGameVersion(http);
  } catch (err) {
    if (!isThirdPartyOutage(err) || !cached) throw err;
    log.warn("valorant-api.com is unavailable; using the cached game version", { version: cached.gameVersion.version, error: err });
    return cached.gameVersion;
  }
}

/** Turn E8 (weapons), E9 (content tiers) and the themes into the lookup tables the snapshot needs. */
export function buildCatalogEntries(weapons: unknown, tiers: unknown, themes: unknown = []): Pick<Catalog, "skins" | "tiers"> {
  const themeNames = new Map<string, string>();
  for (const theme of asArray(themes)) {
    const uuid = text(field(theme, "uuid"));
    const name = text(field(theme, "displayName"));
    if (uuid && name) themeNames.set(uuid, name);
  }
  const skins: Record<string, CatalogSkin> = {};
  for (const weapon of asArray(weapons)) {
    const weaponName = text(field(weapon, "displayName")) ?? "Unknown";
    for (const skin of asArray(field(weapon, "skins"))) {
      const name = text(field(skin, "displayName"));
      if (!name) continue;
      const tier = text(field(skin, "contentTierUuid"));
      const firstChroma = asArray(field(skin, "chromas"))[0];
      const skinIcon = text(field(skin, "displayIcon")) ?? text(field(firstChroma, "fullRender"));
      const themeUuid = text(field(skin, "themeUuid"));
      const collection = themeUuid ? (themeNames.get(themeUuid) ?? null) : null;
      const levels = asArray(field(skin, "levels"));
      // The shop sells level 1, whose video shows the base model; the last level's shows every upgrade.
      const video = levels.map((l) => text(field(l, "streamedVideo"))).findLast((v) => v !== null) ?? null;
      for (const [index, level] of levels.entries()) {
        const uuid = text(field(level, "uuid"));
        if (!uuid) continue;
        skins[uuid] = {
          name,
          weapon: weaponName,
          icon: text(field(level, "displayIcon")) ?? skinIcon,
          tier,
          collection,
          video,
          level: index + 1,
          levelItem: levelItemName(text(field(level, "levelItem"))),
          levelVideo: text(field(level, "streamedVideo")),
        };
      }
    }
  }
  const tierTable: Record<string, CatalogTier> = {};
  for (const tier of asArray(tiers)) {
    const uuid = text(field(tier, "uuid"));
    const name = text(field(tier, "devName")) ?? text(field(tier, "displayName"));
    const color = text(field(tier, "highlightColor"));
    if (uuid && name) tierTable[uuid] = { name, color: color ? color.slice(0, 6) : "ffffff" };
  }
  return { skins, tiers: tierTable };
}

/** Every store skin (one with a content tier) once, sorted by name, for /wishlist autocomplete. */
export function storeSkins(catalog: Catalog | null): StoreSkin[] {
  if (!catalog) return [];
  const byName = new Map<string, StoreSkin>();
  for (const skin of Object.values(catalog.skins)) {
    if (skin.tier !== null && !byName.has(skin.name)) byName.set(skin.name, { name: skin.name, weapon: skin.weapon });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function loadCatalog(path = DEFAULT_CATALOG_FILE): Promise<Catalog | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Catalog;
  } catch {
    return null; // missing or unreadable: it is only a cache
  }
}

export async function saveCatalog(catalog: Catalog, path = DEFAULT_CATALOG_FILE): Promise<void> {
  await writeFileAtomic(path, JSON.stringify(catalog), 0o644);
}

/**
 * The catalog for this game version: the cache when it matches, otherwise E8 + E9.
 * If valorant-api.com is down, the stale cache (or null) is returned: the shop still
 * goes out, and unknown items show their UUID (spec: Error handling).
 */
export async function refreshCatalog(
  http: Http,
  gameVersion: GameVersion,
  cached: Catalog | null,
  path = DEFAULT_CATALOG_FILE,
): Promise<Catalog | null> {
  const usable = cached?.schema === CATALOG_SCHEMA && Object.keys(cached.skins).length > 0;
  if (usable && cached.gameVersion.version === gameVersion.version && !cached.incomplete) return cached;
  try {
    // Themes only add collection names (for the links); a failure there must not stop the shop.
    // Themes and names only add links and recap names; a failure there must not stop the shop.
    const optional = (url: string, what: string) =>
      getJson(http, url, what, 30_000).catch((err: unknown) => {
        log.warn(`could not fetch ${what}; retrying on the next run`, { error: err });
        return { data: null };
      });
    const [weapons, tiers, themes, maps, agents, ranks] = await Promise.all([
      getJson(http, WEAPONS_URL, "E8 weapons", 30_000),
      getJson(http, TIERS_URL, "E9 content tiers"),
      optional(THEMES_URL, "skin collections"),
      optional(MAPS_URL, "map names"),
      optional(AGENTS_URL, "agent names"),
      optional(RANKS_URL, "rank names"),
    ]);
    const names = maps.data && agents.data && ranks.data ? buildNames(maps.data, agents.data, ranks.data, weapons.data) : null;
    const entries = buildCatalogEntries(weapons.data, tiers.data, themes.data);
    // Only collections of store skins: the daily shop never offers the others.
    const collections = [...new Set(Object.values(entries.skins).flatMap((s) => (s.tier !== null && s.collection ? [s.collection] : [])))];
    const fandom = collections.length > 0 ? await resolveFandomTitles(http, collections) : null;
    const catalog: Catalog = {
      schema: CATALOG_SCHEMA,
      gameVersion,
      fetchedAt: new Date().toISOString(),
      ...entries,
      prices: null,
      fandom,
      names: names ?? cached?.names ?? null, // old names beat none: recaps and round events are written with them
      // Retry next run rather than keep a catalog without links or names for the whole game version.
      incomplete: themes.data === null || fandom === null || names === null,
    };
    await saveCatalog(catalog, path);
    log.info("catalog refreshed", { version: gameVersion.version, skins: Object.keys(catalog.skins).length });
    return catalog;
  } catch (err) {
    if (!isThirdPartyOutage(err)) throw err;
    log.warn("valorant-api.com is unavailable; using the cached catalog", { cachedVersion: cached?.gameVersion.version ?? null, error: err });
    return cached;
  }
}

async function getJson(http: Http, url: string, what: string, timeoutMs?: number): Promise<Record<string, unknown>> {
  const res = await http.request(url, { timeoutMs });
  if (!res.ok) throw new UnexpectedResponseError(`${what} returned ${res.status}`);
  try {
    const body: unknown = await res.json();
    if (typeof body === "object" && body !== null) return body as Record<string, unknown>;
  } catch {
    // fall through
  }
  throw new UnexpectedResponseError(`${what} returned a body that is not a JSON object`);
}

function isThirdPartyOutage(err: unknown): boolean {
  return err instanceof NetworkError || err instanceof UnexpectedResponseError;
}

/** valorant-api.com's maps, agents and competitive tiers -> the name tables recaps use. */
export function buildNames(maps: unknown, agents: unknown, ranks: unknown, weapons?: unknown): CatalogNames {
  const names: CatalogNames = { maps: {}, agents: {}, ranks: {}, agentIcons: {}, mapArt: {}, minimaps: {}, weapons: {}, abilities: {}, agentLooks: {} };
  for (const w of asArray(weapons)) {
    const uuid = text(field(w, "uuid"));
    const name = text(field(w, "displayName"));
    if (uuid && name) (names.weapons as Record<string, string>)[uuid.toLowerCase()] = name;
  }
  for (const map of asArray(maps)) {
    const name = text(field(map, "displayName"));
    if (!name) continue;
    const path = text(field(map, "mapUrl"));
    const uuid = text(field(map, "uuid"));
    const art = text(field(map, "splash"));
    const minimap = text(field(map, "displayIcon"));
    const n = (key: string) => field(map, key);
    const [xMultiplier, yMultiplier, xAdd, yAdd] = [n("xMultiplier"), n("yMultiplier"), n("xScalarToAdd"), n("yScalarToAdd")];
    const places = asArray(field(map, "callouts")).flatMap((c) => {
      const [x, y] = [field(field(c, "location"), "x"), field(field(c, "location"), "y")];
      const label = [text(field(c, "superRegionName")), text(field(c, "regionName"))].filter(Boolean).join(" ");
      return label && typeof x === "number" && typeof y === "number" ? [{ name: label, at: [x, y] as [number, number] }] : [];
    });
    for (const key of [path, uuid?.toLowerCase()]) {
      if (!key) continue;
      names.maps[key] = name;
      if (minimap && typeof xMultiplier === "number" && xMultiplier !== 0 && typeof yMultiplier === "number" && typeof xAdd === "number" && typeof yAdd === "number") {
        (names.minimaps as NonNullable<CatalogNames["minimaps"]>)[key] = { url: minimap, xMultiplier, yMultiplier, xAdd, yAdd, places };
      }
      if (art) (names.mapArt as Record<string, string>)[key] = art;
    }
  }
  for (const agent of asArray(agents)) {
    const uuid = text(field(agent, "uuid"));
    const name = text(field(agent, "displayName"));
    if (uuid && name) names.agents[uuid.toLowerCase()] = name;
    const icon = text(field(agent, "displayIconSmall")) ?? text(field(agent, "displayIcon"));
    if (uuid && icon) (names.agentIcons as Record<string, string>)[uuid.toLowerCase()] = icon;
    if (uuid) {
      const role = field(agent, "role");
      const colors = asArray(field(agent, "backgroundGradientColors")).flatMap((c) => (typeof c === "string" && /^[0-9a-f]{6}/i.test(c) ? [c.slice(0, 6).toLowerCase()] : []));
      (names.agentLooks as NonNullable<CatalogNames["agentLooks"]>)[uuid.toLowerCase()] = { role: text(field(role, "displayName")) ?? null, roleIcon: text(field(role, "displayIcon")) ?? null, colors };
    }
    const slots: Partial<Record<AbilitySlot, string>> = {};
    for (const a of asArray(field(agent, "abilities"))) {
      const slot = SLOTS[text(field(a, "slot")) ?? ""];
      const abilityName = text(field(a, "displayName"));
      if (slot && abilityName) slots[slot] = abilityName;
    }
    if (uuid && Object.keys(slots).length) (names.abilities as Record<string, Partial<Record<AbilitySlot, string>>>)[uuid.toLowerCase()] = slots;
  }
  // The newest episode's table; tier numbers are stable across episodes, names are "IRON 1".
  const newest = asArray(ranks).at(-1);
  for (const tier of asArray(field(newest, "tiers"))) {
    const n = field(tier, "tier");
    const name = text(field(tier, "tierName"));
    if (typeof n === "number" && name && !/^Unused/i.test(name)) names.ranks[String(n)] = titleCase(name);
  }
  return names;
}

function titleCase(name: string): string {
  return name.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase());
}

/** "EEquippableSkinLevelItem::KillBanner" -> "Kill banner"; "VFX" stays "VFX". */
export function levelItemName(raw: string | null): string | null {
  const key = raw?.split("::").pop();
  if (!key) return null;
  const words = key.replace(/([a-z])([A-Z])/g, "$1 $2").split(" ");
  return words.map((w, i) => (i === 0 || /^[A-Z]{2,}$/.test(w) ? w : w.toLowerCase())).join(" ");
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}
