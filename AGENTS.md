# AGENTS.md — `pelen`

## North Star

`pelen` is an open-source, opinionated full-stack TypeScript + SolidJS kit designed for rapid development of AI-enabled web applications. Installing `@pelen/kit` gives an application ready-made themes, accessible SolidJS + `@kobalte/core` + Tailwind v4 UI primitives, an `<AppShell>`, a floating chat launcher + horizontally resizable chat sidebar, a Telos-inspired single-row chat composer (with file upload and microphone input hooks), Lothendil-inspired AI Settings components, a streaming chat SSE protocol + Fetch-standard server handler, and the quota-aware `@pelen/kit/ai` LLM router — all working seamlessly together while remaining clean, composable, and open-sourceable.

## Core Architectural Rules

1. **Single package, strict subpath boundaries.** Root `package.json` publishes `@pelen/kit` with 18 Entry Points listed in the Entry Point Manifest (`scripts/lib/entry-points.mjs`): 15 `web` Entry Points (Web-standard Core; run on every Runtime: Node, Bun, Deno, Cloudflare Workers, Vercel Edge) and 3 Host Entry Points (`host`; Node, Bun and Deno only). `openai` is the sole hard runtime dependency; RPC and UI peers are optional `peerDependencies`:
   - `@pelen/kit` and `@pelen/kit/ai` — quota-aware LLM router, usage ledgers, tools, prompt templates, and agent definitions, Env Source / Credential Source resolution (`readEnv`, `pelen({ env })`, provider `credentialSource`) (only hard runtime dependency is `openai`).
   - `@pelen/kit/ai/fs` — Host Entry Point (Host Capability `fs`): `fileCooldownStore`, `loadPromptFile` / `loadPromptDir`, and the `openCodeAuthFile` Credential Source.
   - `@pelen/kit/themes` — zero-dependency CSS custom properties for 18 built-in palettes (3 core + 10 Omarchy + 5 editorial) plus `--syn-*` syntax tokens, Tailwind v4 bridge (`@pelen/kit/themes/themes.css`, `@pelen/kit/themes/tailwind.css`), and FOUC-free theme runtime.
   - `@pelen/kit/chat` — isomorphic chat SSE protocol, parser/encoder, pure `reduceChat` reducer, `sseTransport`, `scriptedTransport`.
   - `@pelen/kit/chat/server` — Fetch-standard `createChatHandler`, `createChatSessionsHandler`, `createAiSettingsHandler`, `createSSEResponse`, transport-agnostic `createChatEngine` / `createAiSettingsService`, and `memorySessionStore` wired to `@pelen/kit/ai`.
   - `@pelen/kit/system` — isomorphic system telemetry types, formatters, rolling history (`createTelemetryHistory`), `fetchSystemSnapshot`, and `sseSystemTelemetryClient`.
   - `@pelen/kit/system/server` — probe-driven sampler (`createSystemSampler({ probe })`) and Fetch-standard HTTP/SSE handlers (`createSystemHandler`, `createSystemSSEHandler`).
   - `@pelen/kit/system/native` — Host Entry Point (Host Capabilities `os`, `fs`, `child_process`): native System Probe (`createNativeSystemProbe`) and `createNativeSystemSampler`.
   - `@pelen/kit/eval` — isomorphic evaluation domain types, artifact URL sanitizer, SSE protocol/parser/encoder, pure `reduceEvalRun` reducer, Wilson CI & concordance statistics, baseline comparison, JSONL codec, and Fetch/SSE `createEvalClient`.
   - `@pelen/kit/eval/server` — server-side evaluation stores, deterministic/LLM/VLM/panel scorers, concurrent run engine, ingestion adapters, Eval Copilot tools, and Fetch-standard HTTP/SSE handler wired to `@pelen/kit/ai`.
   - `@pelen/kit/eval/fs` — Host Entry Point (Host Capability `fs`): JSON-on-disk `fileEvalStore`.
   - `@pelen/kit/server` — runtime-agnostic `createPelenServer` composer (Pelen Server) with `chatFeature`, `aiSettingsFeature`, `systemFeature`, `evalFeature` and `chatRoute`: one `authorize`, one `onError`, uniform `{ error: { code, message, retryable } }` bodies, built-in Origin Guard, health/version endpoints, Custom Routes.
   - `@pelen/kit/rpc` — isomorphic Zod v4 protocol schemas, typed tRPC client factory (`createPelenClient`), and tRPC adapters (`zod` and `@trpc/client` are optional `peerDependencies`, plus type-only `@trpc/server`).
   - `@pelen/kit/rpc/server` — tRPC v11 router factories (`createPelenTrpc`, `createChatTrpcRouter`, `createAiSettingsTrpcRouter`, `createSystemTrpcRouter`, `createEvalTrpcRouter`, `createPelenRouter`), `zodChatTool`, and Fetch/Hono adapters (`zod` and `@trpc/server` are optional `peerDependencies`).
   - `@pelen/kit/ui` — SolidJS 1.9 + `@kobalte/core` + Tailwind v4 UI kit (`solid-js`, `@kobalte/core`, `clsx`, `tailwind-merge`, `class-variance-authority` are optional `peerDependencies`).
   - `@pelen/kit/skills` — packaged agent skills (`skills/`) teaching coding agents how to install and compose `@pelen/kit` correctly.
   - `@pelen/kit/testing` — framework-free test kit (Test Clock, Scripted Providers with `reply.*`/`fail.*` Script Outcomes, Attempt Trace + `expectRoutes`, seam fakes, `createTestRouter`, `runChatTurn`) that drives the real Router on every Runtime; no peers.
2. **Import-direction invariants** (enforced by `tests/boundaries.test.ts` against the Entry Point Manifest; `npm run verify:package` runtime consumers re-check the built `dist/` on Bun, Deno and edge):
   - `src/index.ts` re-exports only `./ai/index.js`.
   - `src/ai` imports only `openai`; never imports `themes`, `chat`, `system`, `eval`, `rpc`, `ui`, or `skills`.
   - `src/themes` has zero internal or external imports.
   - `src/chat` (client) is isomorphic: zero external, `ai`, or Node-only imports.
   - `src/chat/server` imports only `chat` and `ai` (never `system`, `eval`, `rpc`, or `ui`).
   - `src/system` (client) is isomorphic: zero external or Node-only imports.
   - `src/system/server` imports only `system` (never `ai`, `chat`, `eval`, `rpc`, or `ui`).
   - `src/eval` (client) is isomorphic: zero external, `ai`, or Node-only imports.
   - `src/eval/server` imports only `eval` and `ai` (never `chat`, `system`, `rpc`, or `ui`).
   - `src/server` imports only leaf modules of `chat`, `chat/server`, `ai`, `system`, `system/server`, `eval`, `eval/server` (never any area `index.js` barrel, host-specific probe/file-store modules, `rpc`, `ui`, or any `node:*`); `tests/server/runtime-agnostic.test.ts` additionally walks the built `dist/server` JS and `.d.ts` closures.
   - `src/rpc` (client) imports only `chat` (client), `system` (client), `eval` (client), `themes`, and optional RPC client peers (`zod`, `@trpc/client`, type-only `@trpc/server`); zero `ai`, server, or Node-only runtime imports.
   - `src/rpc/server` imports only `rpc`, `chat`, `chat/server`, `ai`, `system`, `system/server`, `eval`, `eval/server`, and optional RPC server peers (`zod`, `@trpc/server`) (never `ui` or a Host Entry Point).
   - `src/ui` imports only `themes`, `chat` (client), `system` (client), `eval` (client), and UI optional peers (`solid-js`, `@kobalte/core`, `clsx`, `tailwind-merge`, `class-variance-authority`); never `ai`, `rpc`, or `*/server`.
   - `src/skills` imports nothing outside `src/skills` (no `node:*`; skill content is embedded in `src/skills/data.ts`).
   - Host Entry Points: `src/ai/fs` imports only `ai` and `node:*`; `src/eval/fs` imports only `eval`, `eval/server`, and `node:*`; `src/system/native` imports only `system`, `system/server`, and `node:*`.
   - Web Entry Points (every manifest row with `runtime: "web"`) never import `node:*` or bare built-ins (including type-only imports), never reference Node globals (`process`, `Buffer`, `__dirname`, `NodeJS`, …), and never import a Host Entry Point. `src/ai/env.ts` is the sole Node-global exemption (structural `globalThis` env reads). `tests/boundaries.test.ts` and the `npm run verify:package` runtime consumers (Bun-only, Deno, edge `vm` with Web globals only) enforce this.
   - `src/testing` uses relative imports only (never `node:*` or external packages) into `testing`, `ai`, `chat`, `chat/server`, `system`, `system/server`, `eval` and `eval/server` (never `rpc`, `ui`, `themes` or `skills`); it never imports `src/index.ts` or `src/ai/index.ts`, and imports from `system/server` and `eval/server` are type-only. Its transitive runtime imports must be free of Node built-ins.
   - `src/cli` (the non-Entry-Point Scaffold CLI behind the `pelen` bin) imports only `node:*` and `src/cli`.
   - Server-only (including `src/server`) and React consumers MUST never pull `solid-js` or `@kobalte/core`; non-RPC bundles never pull `@trpc/*` or `zod`.
3. **Database-agnostic seams.** Never couple `pelen` to SQLite, Postgres, Drizzle, or any ORM. Persistence and host integration sit behind clean interfaces (`CooldownStore`, `ChatSessionStore`, `UsageLedger`, `SystemProbe`, `EvalStore`, and AI override callbacks) with in-memory/file/native defaults.
4. **Zero secret leaks.** API keys (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, OpenCode Go credentials) are resolved server-side at runtime from an explicit `apiKey`, an Env Source (`process.env`, `Bun.env`, `Deno.env`, or Workers `env` bindings), or a Credential Source (e.g. `openCodeAuthFile()` from `@pelen/kit/ai/fs`). Never commit keys, never embed keys in `site/` or `demo/` client bundles, and never forward raw provider error bodies to chat clients.
5. **Public-specifier dogfooding.** `site/` (Cloudflare Pages docs at `pelen.dev`) and `demo/` (local evaluation baseline with its own `demo/package.json`) import only public `@pelen/kit/*` specifiers, never `../src/*`.
6. **Keep `skills/` and `GLOSSARY.md` synchronized.** Whenever public Entry Points, theme tokens, chat events, or UI components change, update `skills/` (so `@pelen/kit/skills` and docs downloads stay accurate) and `GLOSSARY.md`. This is enforced by `npm run docs:check` (ADR 0016), per category: Entry Points, Chat Events and theme IDs must appear in `skills/`, the site and `GLOSSARY.md`; theme tokens in the pelen-themes skill and `site/content/themes.md`; UI components in `site/content/components.json` and the pelen-ui skill (subparts or a Docs Baseline entry excepted).
7. **Document every public export.** TSDoc follows `docs/tsdoc-style.md` and is enforced by the Doc Coverage Gate (`npm run docs:coverage`, `tests/docs/`). The API Reference (`/api/<entry>`, `/docs/api/<entry>.md`, `llms-full.txt`) is generated from the built declarations at `site:build`; never hand-edit it.
8. **Known Model IDs in docs.** Model IDs in `site/content/*.md`, `site/content/components.json`, `skills/*/SKILL.md`, `README.md`, `GLOSSARY.md`, `AGENTS.md`, `src/ui/**/*.tsx`, `demo/**/*.{ts,tsx}` and `site/src/**/*.{ts,tsx}` must be current `KNOWN_MODELS` IDs (`src/ai/models.ts`); update a lifecycle there when a vendor deprecates or retires a model, and every doc snippet must type-check or carry `no-check: <reason>`.

## Deploy & Release

Full runbooks live in repo-local maintainer skills (never shipped to consumers; `.claude/skills` symlinks to `.agents/skills`). Load them before deploying or releasing:

- `.agents/skills/pelen-site-deploy/SKILL.md` — `https://pelen.dev` on Cloudflare Pages: automatic deploy, `npm run site:deploy`, infrastructure, token rotation, troubleshooting.
- `.agents/skills/pelen-release/SKILL.md` — releasing `@pelen/kit`: version bump PR, `vX.Y.Z` tag, npm Trusted Publishing, recovery.

Hard rules:

- **pelen.dev deploys automatically** when site-affecting changes merge to `main` (`.github/workflows/pages.yml`). PRs only build. Use `npm run site:deploy -- --production` solely to recover from a broken CI deploy, from a clean `main` matching `origin/main`.
- **Releases are tag-driven:** bump the version on a PR (`npm version <patch|minor|major> --no-git-tag-version`), merge, then push a `vX.Y.Z` tag on `main`. `.github/workflows/release.yml` publishes to npm with provenance and creates the GitHub Release.
- **Never add an `NPM_TOKEN`** or any npm/Cloudflare token to the repo or repo-level CI secrets, and never `npm publish` locally. npm trusts exactly `DennisLoska/pelen` + `release.yml` (do not rename it); Cloudflare secrets live only in the `main`-restricted `cloudflare-pages` GitHub environment.
- Maintainer skills belong in `.agents/skills/`, never in `skills/` (that folder is the public `@pelen/kit/skills` content shipped to npm and pelen.dev).

## Key Commands

- `npm run typecheck` — TypeScript check across library and site
- `npm run lint` — ESLint across library, tests, site, and demo
- `npm run test` — Build + full Vitest suite (`node` + `jsdom`/Solid projects)
- `npm run build` — Build `dist/` (`ai`, `ai/fs`, `themes`, `chat`, `system`, `system/native`, `eval`, `eval/fs`, `server`, `rpc`, `ui`, `skills`, `testing`, `cli`)
- `npm run template:write` — Regenerate `src/cli/template.ts` (and sync template dependency ranges) from `templates/app/`
- `npm run test:bun` / `npm run test:deno` — Build + Node-project Vitest suite under Bun (`bun --bun run test:bun`) or Deno
- `npm run docs:coverage` — Doc Coverage Gate over the built `.d.ts` (TSDoc rules + Doc Example compilation; run `npm run build` first; `-- --entry <slug>` to scope)
- `npm run verify:package` — Pack tarball and verify server-only (Node/Bun), React/plain, and Solid/TW4 consumers, plus Runtime consumers (Bun-only, Deno, edge) when their binaries exist. Flags (after `--`): `--runtimes=bun,deno,edge` selects Runtimes, `--require-runtimes` fails instead of skipping a missing Runtime, `--runtime-only` skips the standard consumers, `--bun` is shorthand for `--runtimes=bun --require-runtimes`
- `npm run build:testing` — Build the Testing Kit and its dependencies
- `npm run test:runtimes` — Build, then run the `@pelen/kit/testing` conformance cases under `bun test` and `deno test --no-check --no-prompt` (zero Deno permissions: the kit must stay hermetic; needs Bun and Deno 2 locally; CI job `testing-runtimes`)
- `npm run site:build` — Build the Cloudflare Pages docs site for `pelen.dev` (including `llms.txt`, `llms-full.txt`, and skill downloads)
- `npm run site:deploy` — Build and deploy `site/dist` to Cloudflare Pages via Wrangler CLI. Defaults to a preview of the current branch (`--branch`, `--dry-run`, `--skip-build`; never `main` implicitly); `--production` requires a clean `main` matching `origin/main` (`--force` bypasses with a warning)
- `npm run demo` — Run the local evaluation baseline (`demo/` with its own `demo/package.json`)
- `npm run docs:check`: Docs↔code sync gates (snippets, model IDs, Entry Points, numeric claims, exported-API docs, rule-6 coverage, generated artifacts); run `npm run build` first. `--live` also compares pelen.dev, `--prune-baseline` shrinks the Docs Baseline (ADR 0016)
