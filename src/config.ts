// Environment variables (spec: Storage & secrets). The Riot cookie is not one of them.

import { z } from "zod";

const snowflake = z.string().regex(/^\d{17,20}$/, "must be a Discord ID (17-20 digits)");

const schema = z.object({
  DISCORD_TOKEN: z.string().min(50, "looks too short for a bot token"),
  DISCORD_GUILD_ID: snowflake,
  DISCORD_CHANNEL_ID: snowflake,
  DISCORD_OWNER_ID: snowflake,
  RIOT_COOKIE_FILE: z.string().default("config/riot-cookie"),
  // "off": no owner shop and no cookie, for a test bot (spec: Environments). Members still link and are served.
  OWNER_SHOP: z.enum(["on", "off"]).default("on"),
  // The commit this build came from, set by the deploy; logged at start so testers can tell what runs.
  DEPLOY_SHA: z.string().regex(/^[0-9a-f]{7,40}$/, "a git commit hash").optional(),
  RIOT_SHARD: z.string().regex(/^[a-z]+$/, "lowercase letters only, e.g. ap").optional(),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  HEALTHCHECK_URL: z.url().optional(),
  // Match recaps (Match Recap Spec). "on" needs the Presence Intent switched on in the Developer Portal.
  RECAP: z.enum(["on", "off"]).default("off"),
  RECAP_CHANNEL_ID: snowflake.optional(),
  RECAP_QUEUES: z
    .string()
    .regex(/^[a-z]+(,[a-z]+)*$/, "comma-separated queue names, e.g. competitive,unrated,swiftplay")
    .default("competitive,unrated,swiftplay"),
  // After a recap with two or more tracked teammates, reply with the squad's MVP and bottom frag.
  RECAP_VERDICT: z.enum(["on", "off"]).default("on"),
  // The language blame, praise and appeal lines are written in (Gemini); empty means the lines file's, else English.
  VERDICT_LANGUAGE: z.string().max(40).optional(),
  // Your own built-in lines and Gemini's slang hint (src/verdict.ts VerdictLines); optional.
  VERDICT_LINES_FILE: z.string().default("config/verdict-lines.json"),
  // HenrikDev key for recaps of followed friends (Match Recap Spec). Without it, only the linked tier.
  HENRIK_API_KEY: z.string().min(10, "looks too short for a HenrikDev key").optional(),
  // The coach (src/coach.ts): tips under each recap, written by Gemini. Off without a key.
  GEMINI_API_KEY: z.string().min(20, "looks too short for a Gemini API key").optional(),
  GEMINI_MODEL: z.string().regex(/^[a-z0-9.-]+(,\s*[a-z0-9.-]+)*$/, "a model name, or several separated by commas").optional(),
  // The wishlist web page (src/web.ts): its public address. Needs TOKEN_KEY (the page's links are signed
  // with a key derived from it). Served on WEB_PORT inside the container; publish it through a proxy.
  WEB_URL: z.url({ protocol: /^https$/ }).transform((u) => u.replace(/\/+$/, "")).optional(),
  WEB_PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  // Seals members' refresh tokens (src/secretbox.ts). Without it, /link is off and only the owner is served.
  TOKEN_KEY: z
    .string()
    .refine((v) => Buffer.from(v.trim(), "base64").length === 32, "must be 32 random bytes, base64 (openssl rand -base64 32)")
    .optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  // .env.example ships empty values; treat empty as unset so defaults apply.
  const present = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v.trim() !== ""));
  const result = schema.safeParse(present);
  if (!result.success) {
    // Issue messages name the variable and the rule, never the value.
    const problems = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid configuration: ${problems}`);
  }
  return result.data;
}
