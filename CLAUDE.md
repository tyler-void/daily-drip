# daily-drip

Discord bot that posts the owner's daily Valorant shop after each reset. The spec, `Valorant Store Checker — Spec.md`, is the source of truth: read it first, and update it when behaviour changes.

`AGENTS.md` describes the development flow (branches, pull requests, CI, merging in UTC with `scripts/merge-pr.sh`, deploys, the test bot). Follow it.

**Current task:** the open acceptance checks in `docs/step-6-deploy.md`, run on `home-server`.
Never change the repo's visibility without the owner's explicit OK.

- **Runtime:** Bun 1.3.14, TypeScript run directly. Erasable syntax only (`erasableSyntaxOnly`, `.ts` import extensions), so falling back to Node stays cheap; Bun-specific APIs go only in `src/http.ts`.
- **Commands:** `bun install`, `bun test`, `bun run typecheck`, `bun start` (needs `.env` and `config/riot-cookie`).
- **Branches:** work on a feature branch and open a pull request into `dev` (the test bot runs it); a pull request from `dev` into `main` releases. Both branches take changes only through a pull request with green CI. Merge with `scripts/merge-pr.sh <n>` only, never GitHub's merge (it stamps the merger's time zone). Merge into `main` only with the owner's OK. Spec: Environments; `AGENTS.md`.
- **Deploy:** automatic. A timer on `home-server` deploys `main` to `~/daily-drip` (prod) and `dev` to `~/daily-drip-dev` (test bot) once CI passes (`scripts/autodeploy.sh`). `DEPLOY_HOST=home-server [DEPLOY_DEST=daily-drip-dev] scripts/deploy.sh` is the manual way. The server's `.env`, `config/` and data volumes are the owner's; neither script touches them.
- **Secrets:** the Riot cookie (`config/riot-cookie`, and the rotated jar in `data/state.json`) gives full account access and gets around 2FA. Never print, commit, paste or upload it, or the Discord token. `.env`, `config/` and `data/` are gitignored. All output goes through `src/log.ts` (`redact`).
- **One running instance per cookie and per bot token:** two would split the cookie rotation, and both would answer the slash commands.
