// How it works: one embed on how to use the bot, listing only what this bot has switched on. Shown
// from /drip's "How it works" button, privately; "Post it for everyone" shares it in the channel.

import type { APIEmbed } from "discord.js";
import { fill, S } from "./strings.ts";

export interface HelpInfo {
  /** Members can /link their own Riot account. */
  linking: boolean;
  /** Match recaps are on. */
  recaps: boolean;
  shopChannelId: string;
  recapChannelId: string;
}

const ACCENT = 0xcba6f7; // Enhalation accent (Mocha mauve)

/** The next daily shop reset, 00:00 UTC, as a Discord timestamp: each reader sees their own time. */
export function nextReset(now: number): string {
  const d = new Date(now);
  const reset = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1) / 1000;
  return `<t:${reset}:t>`;
}

export function helpEmbed(info: HelpInfo, opts: { isOwner: boolean; shared: boolean; now: number }): APIEmbed {
  const fields: NonNullable<APIEmbed["fields"]> = [];

  fields.push({
    name: S().helpPanelName,
    value: [
      S().helpPanelIntro,
      `${info.linking ? S().helpPanelLink : ""}${S().helpPanelButtons}${info.recaps ? S().helpPanelRecaps : ""}.`,
    ].join("\n"),
  });

  fields.push({
    name: S().helpShopName,
    value: [
      fill(S().helpShopPosted, { channel: `<#${info.shopChannelId}>`, time: nextReset(opts.now) }),
      S().helpShopMenus,
    ].join("\n"),
  });

  if (info.recaps) {
    fields.push({
      name: S().helpRecapsName,
      value: [
        fill(S().helpRecapsOn, { channel: `<#${info.recapChannelId}>` }),
        S().helpRecapsButtons,
        S().helpRecapCommand,
        S().helpDeaths,
        S().helpReplay,
      ].join("\n"),
    });
    fields.push({
      name: S().helpVerdictName,
      value: [
        S().helpVerdictPlayer,
        S().helpVerdictSquad,
        S().helpVerdictButtons,
      ].join("\n"),
    });
  }

  if (opts.isOwner && !opts.shared && info.recaps) {
    fields.push({ name: S().helpOwnerName, value: S().helpOwner });
  }

  return {
    title: S().helpTitle,
    color: ACCENT,
    description: S().helpIntro,
    fields,
    footer: { text: opts.shared ? S().helpFooterShared : S().helpFooterPrivate },
  };
}

/** How it works for the web page: the same sections as the embed, as plain lines, with channel mentions
 *  turned into names ("#shop"), since a web page can't render Discord's. Timestamps (<t:…:t>) stay for
 *  the page to show in the reader's own time. */
export interface HelpPage {
  title: string;
  intro: string;
  sections: { name: string; lines: string[] }[];
}

export function helpPage(info: HelpInfo, opts: { isOwner: boolean; now: number }, channelName: (id: string) => string | null): HelpPage {
  const embed = helpEmbed(info, { isOwner: opts.isOwner, shared: false, now: opts.now });
  const plain = (text: string) => text.replace(/<#(\d+)>/g, (_, id: string) => `#${channelName(id) ?? "channel"}`);
  return {
    title: embed.title ?? "",
    intro: plain(embed.description ?? ""),
    sections: (embed.fields ?? []).map((f) => ({ name: plain(f.name), lines: plain(f.value).split("\n").filter(Boolean) })),
  };
}
