# Working on daily-drip: a guide for AI agents

This file tells an AI coding agent (Claude Code, Codex, Copilot and the like) how work flows in this repo, from a change on a branch to the bot your friends use. Read it before changing anything. Humans are welcome to read it too.

## What this is

A Discord bot that posts each member's daily VALORANT shop, the Night Market, match recaps, and a web app (wishlist, collection, shops, stats, agents, settings). Bun 1.3.14 runs TypeScript directly; erasable syntax only (`.ts` import extensions), and Bun-only APIs stay in `src/http.ts`.

- **The spec is the source of truth:** `Valorant Store Checker — Spec.md`. Read the sections your change touches, and update the spec in the same pull request when behaviour changes.
- **The web app's visual system:** `DESIGN.md` (colours, type ramp, layout, components). New UI follows it; a new colour or size is added there on purpose, not slipped in.

## Two bots, one repo

| | prod | test bot |
| --- | --- | --- |
| Branch | `main` | `dev` |
| Who uses it | the whole server | testers, in a test channel |
| Owner shop | on (the owner's cookie) | off (`OWNER_SHOP=off`); everyone links their own Riot account |
| Web | `drip.` | `drip-dev.` |

Both run on the owner's home server, each in its own folder with its own `.env`, data volume and image (spec: Environments). They never share a Discord bot token or a Riot cookie: one token or cookie driving two processes splits the cookie's rotation, and both would answer the slash commands.

## The flow, from idea to prod

1. Branch from `dev`: `git switch -c feat/<short-name> dev` (or `fix/…`, `docs/…`).
2. Make the change, with its tests, and update the spec (and `DESIGN.md` for visual changes).
3. Check locally: `bun install`, `bun run typecheck`, `bun test`. For the web app, also look at it (below).
4. Commit (rules below) and push the branch.
5. Open a pull request into `dev`. CI runs the `test` check on GitHub's runners.
6. When `test` is green, a maintainer merges it **locally** with `scripts/merge-pr.sh <number>` (see Merging).
7. Within about a minute the server deploys `dev` to the test bot. Testers try it there.
8. Release: a pull request from `dev` into `main`. **Every release needs the owner's explicit OK**; an earlier OK never carries over. Merged the same way, then the server deploys `main` to prod.

`dev` and `main` accept changes only through pull requests with a green `test` check (GitHub rulesets). Force pushes and branch deletion are blocked for everyone. The repo admin may push merge commits made with `scripts/merge-pr.sh`; nothing else goes straight to `dev` or `main`.

## Commits

The repo is public, and its history is kept free of personal details. Every commit must have:

- **UTC dates.** Commit with `TZ=UTC git commit …`. A commit in your local zone puts the zone into public history.
- **No `Claude-Session:` lines** in messages. `Co-Authored-By:` lines are fine, and credit contributors with them.
- **No private details** in files or messages: no real host names (the docs say `home-server`), no time zone, country or local language text, no names of the server's members, no account IDs beyond the repo's own noreply identity.
- A message that says what changed and why, in plain sentences.

Before pushing, scan what you're about to push:

```sh
git log -p origin/dev..HEAD | grep -c -i -P 'Claude-Session|/home/'   # expect 0
git log --format='%ai | %ci' origin/dev..HEAD | grep -v '+0000 | .*+0000$'   # expect nothing
```

## Merging

Never use GitHub's Merge button, `gh pr merge`, or the merge API. GitHub stamps the merging person's own time zone on the merge commit (even with a `Time-Zone` header), and that zone would land in public history.

A maintainer runs `scripts/merge-pr.sh <number>`. It merges into `dev` or `main` with a merge commit dated UTC, and only if:

- the pull request is open;
- the `test` check passed on its exact head;
- the working tree is clean;
- no commit in it has a non-UTC date or a `Claude-Session:` line.

GitHub marks the pull request merged once the push lands.

A contributor's commits that fail those checks are re-dated to UTC (keeping their author) or their session lines removed before merging. Their authorship stays.

## CI

`.github/workflows/ci.yml`, check name `test`: `bun install --frozen-lockfile`, `bun run typecheck`, `bun test`, on GitHub's runners, for every pull request into `dev` or `main` and every push to them. The actions are pinned to commits. Pull requests from forks may need a maintainer's approval before CI runs.

## Deploys

Nobody deploys by hand in the normal flow. A timer on the server (`scripts/autodeploy.sh`, installed as a reviewed copy outside the repo) checks `main` and `dev` every minute. When a branch moved and `test` passed on that exact commit, it builds that environment and restarts it. If the bot doesn't log `running` within two minutes, it puts the previous image back.

- The bot logs the commit it runs at start (`"version":"<sha>"`), so a tester can tell which build answers.
- The repo is public, so there is no self-hosted runner: code from a pull request never runs on the server, and no secret lives in GitHub.
- `scripts/deploy.sh` is the manual fallback, for the owner.
- Changing `scripts/autodeploy.sh` changes nothing on the server until the owner re-installs it.

## Secrets

The Riot cookie (`config/riot-cookie`, and the rotated jar in `data/state.json`) gives full access to an account and gets around 2FA. Never print, log, commit, paste or upload it, nor the Discord token, `TOKEN_KEY`, or any `.env` value. `.env`, `config/` and `data/` are gitignored. All output goes through `src/log.ts` (`redact`). The server's `.env`, `config/` and data volumes belong to the owner; no script writes them.

## Text and translations

The bot speaks the server's language in production. English defaults live in `src/strings.ts`, and the web app's strings are also listed in `PAGE_STRINGS` (`src/web.ts`). The production translations live in the server's own config file, not in this repo, and the owner's side adds them. So:

- add new text in English to `src/strings.ts`, with the same `{placeholders}` the code fills;
- add web text to `PAGE_STRINGS` too;
- say in the pull request which new keys need translating before the release;
- never write the server's language into tracked files.

## The web app

- **One screen from a laptop up.** At 1200×600 and larger, every section fits the window and the page never scrolls. A list that doesn't fit turns pages (`paginate` in `web/app.js`), with a pager whose next button names what the next page starts with. Phones scroll.
- **Look at it, don't guess.** `bun scripts/preview.ts` serves the app with real skin art and fake data at `http://localhost:8765/#l.preview`. Changes to `web/` show on reload; server changes need a restart. Navigating to the same URL with only a different `#…` doesn't reload the page.
- **Measure layout.** If you have a layout-audit tool, run it at phone, tablet and desktop sizes on every section, and fix what it finds before asking for review.
- **Content is escaped.** Anything from data goes through `esc()` before it reaches HTML. The page runs under a strict CSP: no outside scripts; images only from the site and `media.valorant-api.com`.

## When you're unsure

Ask the owner rather than guessing about anything outward-facing: a release to `main`, a message the bot posts, a server setting, a secret. Everything else (code, tests, docs on a branch) is yours to do through a pull request.
