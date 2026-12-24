# daily-drip — Match Recap Spec

Nov 25, 2026

## Goal & scope

After every match played by someone on the recap roster, daily-drip posts one recap: result, map, queue, and each tracked player's agent, K/D/A, ACS, HS%, ADR and RR change, plus the full 10-player scoreboard. It adds no Riot traffic while nobody on the roster is playing.

The roster has two tiers, decided by what the bot already holds:

| Tier | Who | Data source | RR change |
| --- | --- | --- | --- |
| Linked | The owner, and members who `/link`ed for the shop | Riot `pd` endpoints with that person's own session | Exact, from competitive updates |
| Followed | Friends who are not linked and add their own Riot ID with `/recap join` | HenrikDev API | From HenrikDev MMR history |

**MVP**

- Recaps for competitive, unrated and swiftplay; one message per match, even when several tracked players were in it.
- Presence-gated polling (Triggers), with a slow sweep as a safety net.
- `/recap on`, `off`, `join`, `leave`, `list`, and the owner-only `/recap remove`.

**After MVP**

- KAST, first bloods, clutches; weekly summary with an RR chart.

**Non-goals**

- tracker.gg as a source (Data sources explains why).
- Tracking anyone who has not opted in themselves.
- Deathmatch, team deathmatch and custom games.

## Data sources

Use each person's own Riot session when the bot has one, HenrikDev otherwise, and never tracker.gg. One match-details call returns every player's stats, so a team recap costs no more than a solo one.

| Source | Used for | What it returns | Cost | Status |
| --- | --- | --- | --- | --- |
| Riot `pd`, person's own session | Linked tier | History, details for all 10 players, competitive updates with exact RR | \~3 calls per match + a session per hour | Endpoints documented on [valapidocs](https://valapidocs.techchrism.me/endpoint/match-history); same risk profile as the shop |
| Riot `pd`, owner's session, someone else's PUUID | Optional shortcut for the followed tier | Same as above | Same | Unverified: valapidocs neither allows nor forbids it. Spike S2 decides; if it is refused, drop it |
| [HenrikDev](https://docs.henrikdev.xyz) v4 | Followed tier | Matches with per-player stats incl. head/body/leg shots; MMR history with `last_change` | Rate limit per key; background Riot fetches count too | Free key from the HenrikDev dashboard |
| tracker.gg internal API (`api.tracker.gg/api/v2/valorant/...`) | Nothing | Profile and match pages | n/a | **Rejected.** Tracker Network staff: "We don't allow anyone to use our internal API" ([forum](https://feedback.tracker.gg/t/valorant-api-inquiry/28078)). Their public API has no Valorant |

**Source chain per roster entry:** linked → own session; followed → owner's session if S2 passes, else HenrikDev. The chain is fixed when the entry is created and re-evaluated only when someone links or unlinks.

The tracker.gg request that works in a browser rides on that browser's tracker.gg session and Cloudflare clearance. A bot replaying it would break that rule and would need to keep beating Cloudflare, for data the bot can already get first-hand.

## Triggers

Presence decides **when to poll**, not when a match ended. The game client stays open between matches, so "Playing VALORANT" usually spans a whole session of several matches (inferred; spike S1 confirms).

1. **Playing:** while a roster member's Discord presence shows a Playing activity named `VALORANT` (case-insensitive), poll their newest match every 4 min.
2. **Stopped:** when that activity disappears, poll at +2, +5 and +10 min, then stop. Match history can lag a few minutes behind the end of a match.
3. **No presence:** a member who doesn't share activity status, or plays off PC, falls back to a poll every 20 min. Set per roster entry (`trigger: "presence" | "poll"`), defaulting to `presence`.
4. **Sweep:** once a day at 04:00 local, check every roster entry's last 5 matches. Recap anything from the past 24 h that was missed, marked "late".

A poll is one cheap history call. Details, RR and the post happen only when a new match ID shows up.

**Discord setup:** turn on the Presence Intent in the Developer Portal (Bot → Privileged Gateway Intents) **and** add `GatewayIntentBits.GuildPresences` in `startDiscord`. Apps with fewer than 10,000 users can toggle it without review ([Discord](https://support-dev.discord.com/hc/articles/4404772028055)). Listen on `Events.PresenceUpdate`; `oldPresence` can be null, so compare against the bot's own record of who was playing, not against `oldPresence`.

## Riot pd endpoints & stat formulas

Three new endpoints, all with the existing 4 game headers (`gameHeaders` in `src/riot/store.ts`). Numbering continues the main spec's table.

| # | Method | URL | Use |
| --- | --- | --- | --- |
| E10 | GET | `https://pd.{shard}.a.pvp.net/match-history/v1/history/{puuid}?startIndex=0&endIndex=5` | Newest match IDs: `History[].MatchID`, `GameStartTime`, `QueueID` |
| E11 | GET | `https://pd.{shard}.a.pvp.net/match-details/v1/matches/{matchId}` | Everything in the recap |
| E12 | GET | `https://pd.{shard}.a.pvp.net/mmr/v1/players/{puuid}/competitiveupdates?startIndex=0&endIndex=5&queue=competitive` | RR: `RankedRatingEarned`, `RankedRatingAfterUpdate`, `TierAfterUpdate`, matched on `MatchID` |

Sources: valapidocs pages for [E10](https://valapidocs.techchrism.me/endpoint/match-history), [E11](https://valapidocs.techchrism.me/endpoint/match-details) and [E12](https://valapidocs.techchrism.me/endpoint/competitive-updates).

**Session reuse (new rule).** The shop reauths from scratch on every run; recap polls must not. E1 rotates the owner's cookie on every call, so polling every 4 min would rotate it 15 times an hour. Keep each person's `Session` **in memory only** for 50 min (tokens live about an hour), and drop it early on a 401 or `BAD_CLAIMS`. Members' refresh-token sessions are cached the same way. Nothing new is written to `state.json`. Getting a session still goes through the run lock, so a shop run and a recap never refresh the same credentials at once.

**Formulas** (E11; `p` = the player in `players[]`, `R` = `p.stats.roundsPlayed`):

| Stat | Formula | Field source |
| --- | --- | --- |
| K / D / A | `p.stats.kills` / `deaths` / `assists` | E11 `players[].stats` |
| ACS | `p.stats.score / R`, rounded | E11 |
| HS% | Σ headshots ÷ Σ (head + body + leg) over every `roundResults[].playerStats[]` whose `subject` is `p`, across all its `damage[]` entries | E11 |
| ADR | Σ `damage[].damage` over the same entries ÷ `R` | E11 |
| Result, score | `teams[]`: `won`, `roundsWon` for `p.teamId` | E11 (confirmed in S2) |
| Map, agent, rank | `matchInfo.mapId` → valorant-api.com `/v1/maps` (`mapUrl`); `p.characterId` → `/v1/agents` (compare lowercased); `p.competitiveTier` → the last entry of `/v1/competitivetiers` | Confirmed in S2 |
| RR ± | E12 entry with the same `MatchID` | E12 |

`p.stats` can be null (valapidocs); such a player shows as "—" on the scoreboard. A match with `matchInfo.isCompleted` false is retried on the next poll, not posted.

## HenrikDev integration

The followed tier runs on a free HenrikDev key. It is spent through a budget so 10 friends playing at once stay under the limit.

**Key:** generate it on the [HenrikDev dashboard](https://api.henrikdev.xyz/dashboard/) → API Keys → Generate New Key ([auth docs](https://docs.henrikdev.xyz/general/auth.md)). Store it as `HENRIK_API_KEY` in `.env` and send it in the `Authorization` header. Register it with `addSecret` so `log.ts` redacts it. Without the key, `/recap join` is off and only the linked tier works.

| # | Path on `https://api.henrikdev.xyz` | Use |
| --- | --- | --- |
| H1 | `/valorant/v2/account/{name}/{tag}` | `/recap join`: Riot ID → `puuid`, `region` |
| H2 | `/valorant/v4/by-puuid/matches/{region}/pc/{puuid}?size=1` | Poll: newest match with full player stats (`score`, `kills`, `deaths`, `assists`, `headshots`, `bodyshots`, `legshots`, `damage.dealt`) |
| H3 | `/valorant/v2/by-puuid/mmr-history/{region}/pc/{puuid}` | RR: entry with the same `match_id` → `last_change`, `rr`, `tier` |

Sources: [H1](https://docs.henrikdev.xyz/api-reference/valorant/get-account-v2.md), [H2](https://docs.henrikdev.xyz/api-reference/valorant/get-matches-by-puuid-v4.md), [H3](https://docs.henrikdev.xyz/api-reference/valorant/get-mmr-history-by-puuid-v2.md).

**Budget.** The README gives a Basic key 30 requests a minute ([repo](https://github.com/Henrik-3/unofficial-valorant-api)). Since v4, the Riot fetches HenrikDev makes for you count too ([rate limiting](https://docs.henrikdev.xyz/general/rate-limiting)), so one H2 poll can cost up to 3. Rules:

- One shared budget of 20 units per minute; a poll that would exceed it waits.
- Read `X-RateLimit-Remaining` and `Retry-After` on every answer and trust them over the local count.
- H3 only for competitive matches, and only once a new `match_id` appears.
- ACS, HS% and ADR come from H2's stats with the same formulas as E11. Rounds = length of the match's `rounds` array.

## tracker.gg (rejected)

The endpoint seen in the browser is `GET https://api.tracker.gg/api/v2/valorant/standard/profile/riot/{name}%23{tag}`, with a `matches` sibling. It is not used, for three reasons:

1. **Not permitted.** Asked about this exact `api.tracker.gg/api/v2/valorant/standard/matches/riot/...` URL, Tracker Network replied "We don't allow anyone to use our internal API". Their developer FAQ says the same about any TRN endpoint not in their public docs ([forum thread](https://feedback.tracker.gg/t/valorant-api-inquiry/28078)).
2. **Not reachable unattended.** The browser call works because it carries tracker.gg cookies and Cloudflare clearance. Commercial scrapers of the site recommend residential proxies ([Apify](https://apify.com/aiweb/trackergg-scraper?fpr=p2hrc6)).
3. **Not needed.** Tracker.gg gets its Valorant data from Riot. E11 or H2 give the same per-match numbers first-hand. The only thing missing is tracker.gg's own "Tracker Score".

Revisit only if Tracker Network adds Valorant to its [public API](https://github.com/TrackerNetwork/TRN.Developers).

## Roster & consent

Everyone on the roster put themselves there; the owner can remove people but never add them. Linking for the shop does not count as agreeing to public match recaps.

| Command | Who | Effect |
| --- | --- | --- |
| `/recap on` | Owner or a linked member | Joins the linked tier. On by default for the owner, off for members |
| `/recap off` | Anyone on the roster | Stops recaps for them; keeps the entry so `on` restores it |
| `/recap join riot_id:` | A server member who is not linked | Resolves the Riot ID with H1, adds a followed entry, and tells the owner in the channel |
| `/recap leave` | A followed member | Deletes their entry |
| `/recap list` | Anyone | Roster: Discord name, Riot ID, tier, trigger |
| `/recap remove user:` | Owner only | Deletes anyone's followed entry, or switches a linked member to off |

**Rules**

- One roster entry per Discord user and per PUUID, the same rule as the accounts registry. A Riot ID already on the roster under someone else is refused.
- At most 15 followed entries. That is the HenrikDev budget's ceiling at the poll intervals above.
- `/recap join` explains first, in an ephemeral reply, that their match stats will be posted in the channel. It needs a confirm button.
- When a linked member unlinks, their recap entry goes with them.
- **Decided 2026-11-25 (owner):** automatic recaps stay opt-in; linked members join with `/recap on`, and are never added or pinged before that. `/recap show` stays open for anyone's match, linked or not, since it shows the same public match data tracker sites do, and it pings nobody.
- **Decided 2026-12-24 (owner):** when someone with recaps on plays, linked friends on their team who never set recaps either way are shown with them: their line, a coach's tip, and a place in the squad's verdict. They are never pinged for it, get no RR (only the roster's is read), and their other matches are still not posted. `/drip` and the web app say so to a linked person who never chose ("Only in friends' matches"), with **Turn recaps on** and **Keep me out** beside it. Off means out of friends' recaps too; it's remembered by an entry that is switched off, holds whichever Riot account they link later (their entry follows them), and stopping to follow a Riot ID after linking it counts as off. The owner's remove menu does the same for anyone linked. Unlinking erases the choice with everything else. Only people with recaps on are written to the match log, and so shown on the web app's stats, or named in "Who gets recaps"; turning recaps on again posts nothing from while they were off. Until then a recap named only the roster, so ten matches in a row showed one player of a party of two or three.
- The Riot ID shown is re-read from E11/H2 on each match, since players rename.

## Recap message

One embed per match, in `RECAP_CHANNEL_ID` (falls back to the shop channel). It is posted as soon as the stats are in, then edited once when a late RR change arrives. Its text mentions and pings every roster member who played, through the roster's Discord user ↔ PUUID link, and nobody else (linked friends beside them are named, not mentioned; `postedMatches` keeps them as `friends`); each of their lines starts with their Discord mention. The RR edit doesn't ping again (Discord doesn't notify on edits).

```text
Victory 13–9 · Ascent · Competitive · 38 min        (green; red on a loss, grey on a draw)

Tyler    Jett   21/14/5   ACS 268  HS 24%  ADR 162   +21 RR → Gold 2 (45)
friend1  Sova   15/12/9   ACS 201  HS 19%  ADR 131   +19 RR

Your team                         Enemy team
▶ Jett    Tyler   21/14/5  268    Raze   abc    18/16/3  240
▶ Sova    friend1 15/12/9  201    ...
  Omen    rando1  ...
```

- **Title:** result and score for the tracked players' team, map, queue, duration. If tracked players were on both teams, the title says "Split" and the embed is grey.
- **Description:** one line per tracked player in the match, highest ACS first. RR shows "…" until it is known; after 15 min without it, drop the field.
- **Two fields**, one code block per team, sorted by ACS. Tracked players get a `▶`. Names are cut to 12 characters, so each field stays far under Discord's 1,024-character limit.
- **Footer:** match ID (short) and "late" for sweep finds.

**Dedup and grouping.** `postedMatches` in state maps match ID → Discord message ID, keeping the newest 500. Whoever's poll finds a match first builds the recap for **every** roster member in it. Later polls see the ID and only fill in missing RR by editing the message. A match is recorded only after Discord accepts the post.

## Fit into daily-drip

The recap sits beside the shop and reuses its HTTP client, auth, run lock, catalog and notifier. Written against `main` at commit `26f7cf6`; check `dev` for anything newer before starting. Per `CLAUDE.md`, the main spec gets a "Match recap" section once this ships.

**New modules**

| File | Holds |
| --- | --- |
| `src/riot/matches.ts` | E10–E12: fetch + parse, typed errors |
| `src/henrik.ts` | H1–H3, the 20-units-a-minute budget, key redaction |
| `src/recap.ts` | Pure: E11 or H2 → `MatchRecap`, the formulas, team result |
| `src/roster.ts` | Pure: roster entries and the consent rules, styled after `accounts.ts` |
| `src/sessions.ts` | In-memory session cache, 50 min TTL, for the owner (cookie) and members (refresh token) |
| `src/recapScheduler.ts` | Presence tracking, per-entry poll timers, the 04:00 sweep |
| `src/notify/recapMessage.ts` | Embed builder, and the RR edit |

**Changed modules**

- `src/riot/store.ts`: export `gameHeaders`.
- `src/members.ts`: split the session part out of `fetchMemberShop`, so recap and shop share one refresh path.
- `src/notify/discord.ts`: `GuildPresences` intent, a `PresenceUpdate` hook, send and edit for recap messages.
- `src/commands.ts`: the `/recap` subcommands.
- `src/catalog.ts`: maps, agents and competitive tiers from valorant-api.com, cached per game version like the skins.
- `src/config.ts` + `.env.example`: `HENRIK_API_KEY` (optional), `RECAP_CHANNEL_ID` (optional snowflake), `RECAP_QUEUES` (default `competitive,unrated,swiftplay`).
- `src/state.ts`: a `recap` block, defaulted in `loadState` the way `accounts` is.
- `src/main.ts`: wiring; README: commands and the privacy note.

**State addition**

```text
recap: {
  roster: { [discordUserId]: { tier: "linked" | "followed", enabled, trigger: "presence" | "poll",
                               puuid, riotName, region, addedAt } },
  postedMatches: [ { matchId, messageId, postedAt, rrPending: puuid[] } ],   // newest 500
  lastSeenMatch: { [puuid]: matchId }
}
```

No token, key or session goes into `state.json`; sessions live in `src/sessions.ts` memory only.

## Error handling

A recap failure never touches the shop: its errors stay in the recap scheduler, and a missed match is caught by the next poll or the sweep. Shared conditions (rate limit, Cloudflare block) pause recap polling the same way they stop a member round today.

| Symptom | Action |
| --- | --- |
| E10/H2 shows no new match after "Stopped" | Expected right after a match; the +2/+5/+10 polls cover it |
| E11 404, or `isCompleted` false | Retry on the next poll; give up on that ID after 30 min |
| E10–E12 401 or `BAD_CLAIMS` | Drop the cached session, get a new one once, retry; a second failure ends that poll |
| Owner's cookie dead, or a member's `invalid_grant` | The shop's existing alert flow handles it; recap polling for that person pauses until it recovers |
| Riot 429 or Cloudflare block | Pause all `pd` recap polls until `Retry-After` (default 1 h); no alert, since the shop alerts already cover it |
| E10 for another PUUID refused (S2 path) | Switch that entry to HenrikDev for good and log once |
| HenrikDev 429 | Wait for `Retry-After`; the budget absorbs it |
| HenrikDev 401/403 | Alert the owner once ("HenrikDev key missing or invalid"); pause the followed tier |
| H1 finds no account on `/recap join` | Ephemeral "No Riot account with that ID"; nothing stored |
| Discord post or edit fails | Retry 3 times with backoff; the match is not marked posted, so the next poll tries again |
| valorant-api.com down | Post with raw IDs where a name is missing |

## Spikes & acceptance

Four spikes in `scripts/recap-spike.ts` come before any module. Each answers one open question, and its answer goes into Unknowns below.

1. **S1, presence.** With the intent on, log every `PresenceUpdate` for the owner over a real session: activity `name`, `type`, `applicationId`. Does "Playing VALORANT" stay up between matches, and does it end within a minute of quitting?
2. **S2, pd.** With the owner's session: E10, E11 and E12 for the owner's last match, then print the recap fields and compare them with the in-game scoreboard. Check the `teams[]` and map/agent/tier field names. Then E10 for one consenting friend's PUUID: 200 or refused?
3. **S3, HenrikDev.** H1 for a friend's Riot ID, then H2 and H3. Log the rate-limit headers and the cost of a cold H2 against a warm one.
4. **S4, session reuse.** Reuse one owner session for E10 at 0, 30 and 55 min. Confirm when it stops working, and that E1 ran once.

**Acceptance** (on the home server, with real accounts)

- [ ] Owner plays a competitive match: a recap is posted within 6 min of its end, and K/D/A, ACS and RR change match the in-game screens.
- [ ] Owner and a linked member in one party: one recap, both marked, both with RR.
- [ ] A followed friend's match, without the owner: recap within 10 min, via HenrikDev.
- [ ] Restarting the bot mid-session posts nothing twice.
- [ ] `/recap off` stops that person's recaps; `/recap leave` deletes a followed entry; a non-owner can't run `/recap remove`.
- [ ] One hour with nobody playing: debug logs show no E10–E12 or H1–H3 calls.
- [ ] A 3-hour session: the owner's E1 ran at most 4 times.
- [ ] The shop still posts on time on a day with recaps.
- [ ] Logs contain no token, cookie or HenrikDev key.
- [ ] Unit tests: the formulas on a fixture E11 and a fixture H2, team result incl. "Split", dedup and grouping, the roster rules, the budget.

## Build status

Built on `dev` and deployed with `RECAP=off` (2026-11-25). Unit tests cover the formulas on an E11 and an H2 fixture (both give identical numbers), the team result incl. split, dedup and grouping, the roster rules, the budget, the scheduler's timing and the `/recap` flows.

| Module | Holds |
| --- | --- |
| `src/recap.ts` | E11 and H2 → `MatchRecap`, team result, ACS sort |
| `src/riot/matches.ts` | E10–E12 with typed errors (`MatchNotReadyError` for E11's 404) |
| `src/henrik.ts` | H1–H3, the 20-units-a-minute budget following HenrikDev's own window |
| `src/roster.ts` | Roster entries and the consent rules |
| `src/sessions.ts` | In-memory sessions, 50 min |
| `src/recapScheduler.ts` | Presence and poll timers, the 04:00 sweep, per-source pauses |
| `src/recapPoll.ts` | One poll: new matches, details, grouping, RR fill-in by edit (not in the module list above) |
| `src/notify/recapMessage.ts` | The embed |
| `src/notify/recapCard.ts` | The recap card image |
| `src/coach.ts` | The coach's tips (Gemini) |
| `src/gemini.ts` | The Gemini model chain, shared by the coach and the verdict |
| `src/verdict.ts`, `src/verdictCommands.ts` | Praise and blame: the verdict, its lines, `/praise`, `/blame` |
| `src/recapCommands.ts` | `/recap` and the join confirmation |

**Differences from the plan above**

- **`RECAP=on|off`** (default off). With `on`, the bot asks for the Presence Intent; if Discord refuses it (close code 4014: not switched on in the Developer Portal), the bot logs how to fix it and starts without recaps, so the shop is never taken down.
- **The shop's owner session is put in the recap cache** after each shop run, so the first recap poll of the day needs no extra sign-in.
- **A followed friend's sweep checks only their newest match** (H2 `size=1`), not the last 5: bigger pages cost more HenrikDev units.
- **RR still pending when the bot restarts is dropped:** the post stays as it is, with "…", because the recap is only kept in memory.
- **`/recap trigger mode:`** lets someone without activity status switch to polling every 20 min.
- **The recap card.** Each recap is posted as an image in the owner's Enhalation design (Catppuccin Mocha ground, glass panels, the peach→pink warm core for a win, one teal spark on the match's top ACS, grain; Bricolage Grotesque, Geist and Geist Mono, bundled in `fonts/` under the SIL Open Font License), with the map's splash and agent icons from valorant-api.com. Its skeleton is the header (result, score, map, mode, length, time) and two full-width team tables, your team first, one row per player with K/D/A, ACS, ADR, HS%, KAST, first kills · first deaths, 4Ks and aces (aces in the warm core); tracked players' rows are marked in mauve and carry their RR and rank, so one or five linked teammates fit the same layout (1400 px wide). Satori lays it out as SVG and resvg (WebAssembly) turns it into a PNG of about 1 MB, which the embed shows; the embed keeps the title, the pings and the footer. Characters the bundled fonts don't have (CJK, Thai, symbols, emoji in Riot IDs) are fetched as needed: just those characters, subset from Google Fonts' Noto families, and emoji from Twemoji on jsDelivr; cached for the process, and a failure leaves only that character as a box. Team Deathmatch, Deathmatch and Escalation scores say "points". If the card can't be drawn within 30 s, the text recap above is posted instead. The container's memory limit went from 256 MB to 512 MB for it.
- **More per player (2026-12-02, the owner's choice).** From both sources: hits on head/body/legs (the card's "H/B/L %" column), damage taken per round beside ADR ("TAKEN"), ability casts by slot (the agent's signature, E, and ultimate are named from valorant-api.com: Sage's Healing Orb and Resurrection), AFK rounds (E11 `behaviorFactors.afkRounds`, H2 `behavior.afk_rounds`), and money: the average spent per round and the most-held gun on pistol rounds (the first of each half: rounds 1 and 13, swiftplay 1 and 5), eco rounds (loadout under 2,500) and buy rounds. KAST left the card and the facts (it still breaks ties in the ranking); since 2026-12-24 the coach has it again, for judging Controllers, Initiators and Sentinels by their job (the owner's choice), while the cards and the blame and praise lines stay without. The blame and praise cards show the signature and ultimate counts (an unused ultimate in red), aces and AFK rounds as chips, and the money line; the coach and the verdict lines get it all in their facts. Kill positions (x/y at each kill, everyone's view direction) are in both sources but not used yet: they could name the callout where someone died and tell a shot in the back; peeks and whiffs aren't in the data.
- **Card art on disk.** Agent icons and map splashes are kept in `data/art/` on the data volume (`ART_DIR`; never in the repo, they're Riot's images): memory first, then disk, then valorant-api.com, and a download is written to disk. When the catalog loads, every icon and splash it names is downloaded ahead (four at a time); map splashes (1920×1080, up to 9 MB) are kept cut to the card's backdrop strip at half size (700×150, about 340 KB: the strip is drawn at 24% opacity under a fade), which took the art from 134 MB to about 11 MB and the container from 243 MB of memory back down, so cards don't wait on valorant-api.com and a restart doesn't lose them. A failed download is tried once more, then again after 5 minutes: on 2026-12-02 a single timeout had left an agent's icon blank on every card until a restart.
- **Dead sign-ins aren't polled.** Once a member's sign-in is known dead (they were told to link again), recap polls stop refreshing it; on 2026-12-04 one dead sign-in was tried every four minutes all night. Refused and failed links are logged with their reason, never the pasted address.
- **The bot's words.** Since 2026-12-02 the same word list also covers `/drip` and everything it opens (fields, buttons, forms, the wishlist view, confirmations), "How it works", linking and unlinking, the shop posts (their menus, skin cards, preview videos) and wishlist DMs, the wishlist, roster and member messages, and the recap settings' replies: about 190 entries in `src/strings.ts`, all replaceable from the lines file's `ui`. The owner's operational alerts (a dead cookie, Riot blocking the login, a missed shop) stay English.
- **The recap's words.** Everything worded on a recap (the embed's title and team names, Coach and its note, the card's result, team names, rounds and footer, `/recap`'s reply, and the buttons under recaps, verdicts and in `/drip`) comes from `src/strings.ts`: English by default, replaced from the lines file's `ui`. Game words (ACS, K/D/A, queue names) stay. The coach writes its tips in the verdict language (`VERDICT_LANGUAGE` or the lines file), with the language rule at both ends of its prompt.
- **The legend (📖 Legend).** A card in the same design explaining every column (K/D/A, ACS, ADR, TAKEN, H/B/L %, FK·FD, 4K, ACE, RR), mark (the mauve row, the teal dot), verdict label, chip and money term, and the buttons; drawn once per process. Its button sits under every recap and verdict and in `/drip`, and answers only the person who pressed it. Its words are English by default; the lines file's `legend` replaces any of them (the labels should stay as the cards print them). The money line also shows what a player carried (their average loadout), since spending can be higher (guns bought for teammates), and a buy-round gun is "mixed" when none was held more than the others (a Breeze swiftplay match on 2026-12-02 had six guns in six buy rounds).
- **Round stats.** From the round-by-round kills (E11 `roundResults[].playerStats[].kills[]` with `roundTime`, `bombPlanter`, `bombDefuser`; H2 `kills[]` with `time_in_round_in_ms` and `rounds[].plant/defuse.player`, rounds counted from 0 in both): KAST (a kill, assist, survival or trade, where the killer dies to the victim's team within 5 s), first kills and first deaths, 4Ks and aces (4 or 5 *different* enemies in a round: a revived player killed twice or a teamkill doesn't count; checked on a real H2 match), plants and defuses. A source without kills leaves them out.
- **The coach.** With `GEMINI_API_KEY` set, each recap carries one tip per tracked player on what to work on, written by Gemini from the match's numbers alone, under the card (and in the text recap). Only numbers, agents, the map and the mode are sent; players are labelled P1–P10, and the answer is held to the coached labels. The models are tried in a chain, newest first: `gemini-4-hydrogen` (Google's recommendation for new projects), `gemini-3.6-flash`, then `gemini-3.5-flash-lite`. A busy answer (5xx), no quota (429), a gone model (404), a 15 s timeout or a network error moves on; 400/401/403 stop. Tested on 2026-12-02 with the owner's free key: Hydrogen, 3.7/3.8 Flash and `gemini-flash-latest` answered 503 "high demand", the other Gemini 4 models 429 (no free quota), 3.6 Flash 200 in 8–12 s or timed out, 3.5 Flash-Lite 200 in under 1 s. `gemini-2.5-flash` was shut down on 2026-12-01 and silently routes to 3.5 Flash-Lite. `GEMINI_MODEL` replaces the chain (one model or a comma-separated list); the log names the model that answered. Tips are cached per match (the RR edit doesn't ask again) and bounded to 45 s; without them the recap goes out as before.
- **Interface (2026-12-02).** `/recap` is now only `/recap player: match:` (the old `/recap show`). Its settings moved to buttons in `/drip` (`src/panel.ts`): **Recaps: on/off** for linked people, **Follow my Riot ID** (a form, then the same private explanation and Confirm button) and **Stop following** for people who aren't linked, **Trigger** (while playing / every 20 min), **👥 Who gets recaps**, and the owner's **remove someone's recaps** menu; the panel redraws with what changed. `/recap` highlights, and the coach covers, everyone the bot knows who played (linked or followed), not only people with recaps on.
  - **Under every recap:** **👑 Praise** and **💀 Blame** open a private menu: the squad's MVP or bottom frag, or any of the ten players (known ones first); the choice is posted in the channel. **🧠 Coach me** answers privately with a tip for the clicker if they played, else for the people the bot knows in that match. The match comes from the shared cache (each posted recap is put there), else a linked person's session, else HenrikDev.
  - **Under every verdict:** **🎲 Another line** redraws the post (card included) with a different line; **⚖️ Appeal** replies with a mock courtroom defence for a blamed player, or a salty objection for a praised one. Verdicts are kept in memory for their buttons (the newest 300); after a restart, old buttons say to run the command again.
  - **Grounded lines (RAG).** Every blame, praise, squad and appeal line is written from a fact sheet, the only things Gemini may state: the match and score, the player's numbers, their place on the team and in the lobby (with the verdict: top frag, mid, bottom frag), their team's ladder by agent (no names) and team averages; the appeal also gets the line it appeals. `{other}` is always a real player (blame: the team's bottom frag; praise: its top frag). The prompt comes in two parts: the persona, task and rules as Gemini's system instruction, and the facts plus retrieved examples as the message, which ends on the language rule again (a "sandwich", so a long context doesn't drift into English). Examples are retrieved from `config/verdict-lines.json`'s `examples` (each with a kind, a verdict and trait tags) by kind, verdict and the player's traits (low HS, many first deaths, entry fragger, many deaths, assists, aces and 4Ks, win or loss), three at most, as tone only; they carry no numbers. Answers are checked: every number must be in the fact sheet, no English words outside a list of game terms (when the language isn't English), not empty, at most 420 characters (models sometimes loop); output is capped at 1024 tokens, and a cut-off answer counts as failed. A failed answer is asked for once more, then a built-in line is used. The squad's MVP and bottom-frag lines are two requests (one request for both ran away).
  - **The Gemini client (`src/gemini.ts`), after Google's gemini-cli, Vercel's AI SDK and Google's docs.** Settings per model generation: Gemini 4 thinks at `low` (its default, `high`, made the first model time out), Gemini 3 at `minimal`, 2.5 Flash with a zero thinking budget; Gemini 4 and 3.6+ get no temperature (they ignore it). A 429's error body decides how long a model is left alone: `RetryInfo` (a daily free-tier quota said 6,144 s on 2026-12-02, until Google's reset) benches it, so it isn't asked before every line; 503, timeouts and network errors move on; a 400 is logged and moves on unless the key is bad; 401/403 stop. The answer is checked before parsing: a blocked prompt, a SAFETY, RECITATION or MAX_TOKENS stop, an empty or non-JSON answer is a failed attempt (retried once), and thought parts are left out; thinking tokens are logged.
  - **Measuring it.** `scripts/eval-lines.ts` runs every case (blame and praise for top, mid and bottom; both appeals; the squad's two lines) once against the real API and scores Gemini's first answer on those checks. With the owner's lines file and 17 examples on 2026-12-02: 70% passing before the fixes above (a runaway squad answer, an over-eager English check), then 88%, then 100% (10 of 10, all grounded, average 163 characters); with the per-model settings and benching, 100% again, about a second per answer.
  - **Language.** Blame, praise and appeal lines come in the language set by `VERDICT_LANGUAGE` (Gemini is told to write in it, the casual way its players talk; English game words stay). The built-in lines are English; `config/verdict-lines.json` (gitignored, like the rest of `config/`) can replace any of them and add a slang hint for Gemini, and may set the language itself (the setting wins). Missing or malformed parts keep the defaults. The coach's tips stay in English.
- **Picking a match (`src/matchPicker.ts`).** In `/recap show`, `/praise` and `/blame`, `match` lists the chosen player's 10 most recent matches, newest first, as "3 · Victory 13–9 · Ascent · Competitive · Jett 21/14/5 · 3h ago"; the value is the match ID. A typed number still counts back (1 = latest), a number filters the list to that match, words filter the labels, and a pasted match ID works too; the player has to have played in it. Discord gives autocomplete 3 s, so the player (10 min), their list (2 min) and each match's details (a shared cache of 300 finished matches) are cached; a list not ready within 2.2 s shows "Loading…", and a linked person's details (E10 lists only IDs) are fetched in the background, one at a time, for the next keystroke. A match by ID comes from the cache, the player's own session (E11), or HenrikDev (H4, `v4/match/{region}/{id}`).
- **Praise and blame (the verdict, `src/verdict.ts`).** The squad's MVP and bottom frag, ranked by the game's Performance Score when everyone being ranked has one, otherwise by ACS, then KAST, then kills minus deaths, each pinged (when the bot knows their Discord account) with a one-liner: hype for the MVP, a good-natured roast for the bottom frag. Gemini writes the lines from numbers and agents only (no names; never about appearance or identity); when it's off, busy or slow (40 s), built-in lines are used, the same ones for a given match. The verdict card shows an MVP panel in the warm core with a crown and a bottom-frag panel in danger with a skull.
  - **`/blame player:` and `/praise player:`** judge one player instead: in the newest match they played with the caller (the first match ID in both of their 10 most recent; `match` overrides; with none in common, their own latest match, said so in the reply), they're **top frag** (1st on their team, ranked the same way), **bottom frag** (last) or **mid**; deathmatch ranks the lobby. Each of the six cases has its own line: blame roasts a bottom frag, teases a mid one, and refuses to blame a top frag, pointing at the team's bottom frag instead (outlined on the card); praise hypes a top frag, backhands a mid one, and credits the carry for a bottom frag. The card shows the player's panel (warm core, glass or danger, with 👑, 😐 or 💀) beside their team's ladder. Only the judged player is pinged.
  - **Automatic** (`RECAP_VERDICT=on`, the default): after a recap with two or more tracked players on one team, the verdict is posted as a reply to it. Not for the sweep's late finds; a failure never touches the recap.
  - **`/praise player: match:`** names only the MVP, **`/blame player: match:`** only the bottom frag, of the player's match (the caller by default; `player` and `match` work as in `/recap show`). The squad is the people the bot knows who are in the caller's voice channel (voice states intent, not privileged), or everyone the bot knows when the caller isn't in one; on the caller's team. With fewer than two of them in the match, the caller's whole team is judged, and strangers are named but can't be pinged.
- **Performance Score (2026-12-24).** Patch 13.06 replaced ACS with it (0 to 500) for MVP and scoreboard order. HenrikDev gives it (`players[].performance.score`), with what it's built from (`.breakdown`); 878 of 880 players in 88 real matches had one, and it named a different team MVP than ACS on 34 of 172 teams. The breakdown holds per-round rates, not points: `adjusted_deaths` is negative (nearer zero is better) and `utility_usage` follows casts per round. Riot's own match details aren't known to have the score, so a match read through a linked player's session is asked for once from HenrikDev before it's posted or judged (`src/performance.ts`; 20 s at most; without it, ACS; a miss isn't asked for again for 10 minutes). The whole team needs scores for the score to rank any of them, and it's read only in the modes that use it. Lines that say "{acs} ACS", the owner's too, give the score instead when that's what ranked them. Missing is null, never 0. The cards show it as SCORE.
- **Roles and ability kits (2026-12-24).** The coach and the verdict lines get each player's role in the match, their usual role from their last 30 competitive matches (`src/roles.ts`: half or more is a main role, otherwise, or with two at exactly half, flex; nothing under 10 matches), and what their abilities do (`src/kits.ts`, numbers in `src/agent-kits.json` from the VALORANT Wiki). They judge a player by the role's job. The data only counts casts per match, so a fact may say an ability was used often or hardly at all, never where it landed or whether it was good; one that comes back by kills or soul orbs is never called underused. Ability seconds and uses are background: a line quoting them fails the number check. After a game patch, an agent or ability the file doesn't know is logged once and falls back to its name.
- **What the team couldn't do.** Under a squad's verdict, one small line may name a job nobody on their team of five could do by their agents' abilities, ultimates aside (`JOBS` in `src/kits.ts`): block sight, find people, open a site, stop a plant or defuse, hold alone, keep the team alive. Shutting abilities down isn't named: 111 of 176 real teams lacked it.
- **The match log, version 2 (`src/matchLog.ts`).** Rows gain `role` (as it was that day), `perf`, `kast`, `fk`, `fd`, `tier`, `rrAfter`, `discordUserId`, `lobby` (averages of the ten players, overall and per role; nobody's name or PUUID) and `v: 2`. Old rows stay readable. A match seen again fills what its rows lacked and never overwrites; RR that arrives late is added when it does. The file is rewritten through a temp file, one write at a time, after a single backup of the version 1 file (`matches.v1.jsonl`); if the file can't be read, nothing is written. `/api/stats` sends a fixed list of fields, so a Discord ID never reaches the browser.
- **Round events (2026-12-24, `src/events.ts`).** From HenrikDev's rounds (`rounds[].stats[].damage_events`, `kills[].location` and `.player_locations`; the winning side's role says who attacked: in 88 real matches the planter was on that side 1,195 times of 1,195). For people with recaps on, `data/events/<matchId>.json` keeps their deaths (place, side, traded, distance to the nearest living teammate), kills, plants, clutches, and per round their hits by body part, damage to enemies, gun and side. Everyone else in the match is only "enemy" or "teammate". Matches already in the log are filled in one a minute at most, newest first, without posting; one that can't be read is tried again after an hour, then ever later. A kill lists where the living stand, so someone listed again after their death counts as revived.
  - **Silly peek.** A death without a kill that round, not traded, not as the last one alive, with at least three of: first to die, no damage dealt, nobody of the team within 2,000 units, within 700 units of an earlier death in the match. "Nobody near" never counts for a Sentinel. The owner approved 20 real flagged deaths on 2026-12-24. The words give the reasons that fired, never what someone saw or meant, always with the rounds played, and nobody is ranked by it.
  - **Bullets landed.** Hits a round, by head, body and legs, and rounds with hits and no kill. The data has no shots fired, so it's never called accuracy. Shotgun rounds are counted apart: each pellet is a hit there.
  - Both stand under the automatic recap for people with recaps on, not for friends shown beside them.
- **`/deaths map: player: side:` (`src/deathCommands.ts`, `src/notify/deathMap.ts`)** posts where someone with recaps on died on a map, over its minimap from valorant-api.com, attack and defence apart: a dot per death, a cross for a silly peek, and a dashed circle with its count around the spot they die in most, from 10 deaths up and at least 3 in one spot. Public, pinging nobody. Buttons under it change the side and a menu changes the map, redrawing the same post. The text names the circled spots by the closest of the map's named places ("near **B Boba**"), if one is within 2,000 units: the data has a point per place, not its outline.
- **▶ Replay (`src/replayCommands.ts`, `src/notify/replay.ts`, `src/notify/gif.ts`)** under an automatic recap whose rounds are kept: the match as a GIF, about half a second a round, 960×540, 0.1 to 0.3 MB. Kills (dots) and deaths (crosses) land on the minimap, the K/D and the score count up, and a line shows kills minus deaths. It's of whoever pressed it if they were in the match, else of someone else in it with recaps on; buttons switch the same post to the others. Posted once per match (a second press links to it), pinging nobody, and drawn from `data/events` alone. The map picture is drawn once and the rest over it: a 30-round match takes about 2 s.
- **Names.** Riot's match data (E11) leaves `gameName` blank in practice, so the bot asks Riot's name service (E13, `PUT pd.{shard}.a.pvp.net/name-service/v2/players` with the PUUIDs, same game headers) for every player's Riot ID. If that fails, tracked players are named from the bot's own records (the roster, and the people `/recap show` knows), and everyone else by their agent, never by a piece of their PUUID. HenrikDev matches already carry names.
- **A linked person whose Riot sign-in has died** is read through HenrikDev by `/recap show` (no exact RR), and the bot logs who it was. Without HenrikDev, `/recap show` says their sign-in has run out and they can `/link` again.
- **Sessions last 60 minutes (S4).** A session answered at 0, 30 and 55 minutes and was refused (`BAD_CLAIMS`) at 65, so the 50-minute cache stays.
- **`/recap show player: match:`** posts a recap on demand (`src/recapLookup.ts`). `player` autocompletes from everyone the bot knows (linked and followed, labelled "Discord name (Riot ID)"), and also takes any Riot ID (`Name#TAG`, looked up through HenrikDev) or a Discord username the bot knows; empty means the person asking. `match` is 1 for the latest, up to 10. Linked people are read through their own session (exact RR); everyone else through HenrikDev. Public, like `/shop`, and it pings nobody.

To turn recaps on: switch on the Presence Intent (Developer Portal → Bot → Privileged Gateway Intents), set `RECAP=on` in the server's `.env`, and redeploy. While on, the owner's presence changes are logged for S1.

## Unknowns & sources

The design rests on five points nobody has checked yet; each has a spike.

| Item | Status | Settled by |
| --- | --- | --- |
| "Playing VALORANT" spans a whole session, not one match | Inferred | S1 |
| E11 field names for `teams[]`, map, agent, tier | **Confirmed 2026-11-25 (S2):** `matchInfo.queueID` (capital ID), `mapId`, `isCompleted`, `gameLengthMillis`; `teams[]`: `teamId`, `won`, `roundsWon`, `roundsPlayed`; `players[]`: `subject`, `teamId`, `partyId`, `characterId`, `competitiveTier`, `stats` {`score`, `roundsPlayed`, `kills`, `deaths`, `assists`}; `roundResults[].playerStats[].damage[]`: `receiver`, `damage`, `headshots`, `bodyshots`, `legshots`. E10 `History[]`: `MatchID`, `GameStartTime`, `QueueID`; E12 `Matches[]` has `QueueID` too | S2 |
| E10 accepts another player's PUUID with the owner's session | Unknown; docs are silent | S2 |
| HenrikDev cost per cold H2 and the Basic key's current limit | **Measured 2026-11-25 (S3):** 30 units per 60 s (`x-ratelimit-limit`, `-remaining`, `-reset`). H1 cost 3 units, H2 2 cold and 1 warm, H3 2. H2's per-player totals gave exactly the same K/D/A, ACS, HS% and ADR as E11 for the same match. H2: `metadata` {`match_id`, `map` {`id`, `name`}, `queue` {`id`}, `started_at`, `game_length_in_ms`, `is_completed`}; `players[]` {`puuid`, `name`, `tag`, `team_id`, `party_id`, `agent` {`id`}, `tier` {`id`}, `stats` {`score`, `kills`, `deaths`, `assists`, `headshots`, `bodyshots`, `legshots`, `damage` {`dealt`}}}; `teams[]` {`team_id`, `won`, `rounds` {`won`, `lost`}}. H3 `data.history[]`: `match_id`, `last_change`, `rr`, `tier` {`id`} | S3 |
| An access token still works at 55 min | About 1 hour per valapidocs | S4 |

**Risks**

- Same as the shop: Riot can change `pd` without notice, and HenrikDev is a free third-party service that can change limits or go away. The linked tier keeps working without it.
- Recaps post friends' stats in a channel. That is why every entry is self-added, and the owner can't add anyone.

**Sources**

- valapidocs: [match history](https://valapidocs.techchrism.me/endpoint/match-history), [match details](https://valapidocs.techchrism.me/endpoint/match-details), [competitive updates](https://valapidocs.techchrism.me/endpoint/competitive-updates), [common components](https://techchrism.github.io/valorant-api-docs/common-components.html)
- HenrikDev: [auth](https://docs.henrikdev.xyz/general/auth.md), [rate limiting](https://docs.henrikdev.xyz/general/rate-limiting), [account v2](https://docs.henrikdev.xyz/api-reference/valorant/get-account-v2.md), [matches v4 by PUUID](https://docs.henrikdev.xyz/api-reference/valorant/get-matches-by-puuid-v4.md), [MMR history v2 by PUUID](https://docs.henrikdev.xyz/api-reference/valorant/get-mmr-history-by-puuid-v2.md), [README](https://github.com/Henrik-3/unofficial-valorant-api)
- Discord: [privileged intents under 10,000 users](https://support-dev.discord.com/hc/articles/4404772028055)
- Tracker Network: [internal API not allowed](https://feedback.tracker.gg/t/valorant-api-inquiry/28078), [public API](https://github.com/TrackerNetwork/TRN.Developers)
- [tyler-void/daily-drip](https://github.com/tyler-void/daily-drip) at `26f7cf6`: `src/accounts.ts`, `src/members.ts`, `src/riot/store.ts`, `src/riot/auth.ts`, `src/state.ts`, `src/notify/discord.ts`, `src/main.ts`, and the main spec's Accounts section
