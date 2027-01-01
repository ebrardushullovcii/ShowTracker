# ShowTracker

Expo + Convex tracker. Run `npm run check` (`lint`, `typecheck`, `test:guardrails`, `test:shield`, `test:watchlist`). EAS skips the last two suites. Never push directly to `main`; bug reports ship via PR + production deploy unless scoped read-only/local.

## Home Watchlist

Changes to which shows appear on Home are especially fragile. Leave `app/(tabs)/home/`, watchlist and feed queries in `convex/shows.ts`, schedule logic in `convex/schedule*.ts`, `scripts/schedule-confidence.mjs`, `scripts/release-timing.mjs`, and related filters, sorting, projections and tests alone unless the task explicitly requires them. Run `npm run watchlist:zone` to check the branch and working tree. For intentional changes, run `npm run check` and verify visibility and ordering in the running app with relevant data.

Recover the 85 historical ADRs with `git show 968d72f^:docs/` and append a filename to read it.

## Repo map

- `app/` contains Expo Router screens and `components/` contains shared UI. Use React Native's `Image`.
- `convex/` contains backend functions. Use relative imports in its bundle. Installed iOS builds may still call public Convex functions. Never remove or rename them or break argument or return shapes. Run `npm run convex:api`.
- `lib/` contains tracking rules, providers, search, recommendations, imports and trailers. Look for tests beside the code and in `scripts/`.
- `scripts/dev/` and `scripts/dev-env.mjs` contain local helpers. Run their tests with `npm run test:dev-tools`.

## Faster tool calls

- While editing, `npm run check:changed` selects lint targets, TypeScript projects and tests from branch and working-tree changes. It follows imports. Use `-- --list` to inspect the plan or `-- path/to/file` to focus it. Dynamic dependencies can be missed. Run `npm run check` before a PR. `npm test` discovers all unit tests. `npm run agent:evals` replays regressions in a temporary copy.
- `npm run dev:env` shows Git state, the public Convex URL, local listeners, binaries and caches. Add `-- --json` for scripts or `-- --sim` for booted simulators.
- `npm run wait-for -- --url http://127.0.0.1:8081/status --text running` checks Metro readiness. For new log lines use `--log metro.log --match Bundled --fail 'Unable to resolve'`. Timeouts are in seconds.
- `npm run -s brief -- --find title=Severance --pick title,status` summarizes piped JSON. Append `--data userShows --limit 50` for a table or `--run --inline-query 'await ctx.db.query("userShows").take(5)'` for a read-only query. Named functions passed to `--run` can write data.
- Call `./node_modules/.bin/convex` directly to skip `npx` startup. A bare `npx tsc --noEmit` misses the separate Convex project.
- `npm run tool-latency` summarizes local T3 history. Use `-- --since YYYY-MM-DD` to narrow the date range. Only request command text with `--top N` when safe to display.
- `eas credentials` waits for keyboard input and can hang unattended. Use `--non-interactive` where supported. Use PR watch tools for long CI runs. Quote `(tabs)`, `[id]` and globs in zsh.

## App Store Connect

Ebrar's Mac and PC have a local release helper outside the repo. It signs App Store Connect API calls with a team App Manager key and is scoped to ShowTracker (app `6831314463`). Use it for review status, builds, TestFlight, metadata and releases. Never print key material.

- macOS: `~/.local/share/ShowTracker/AppStoreConnect/asc status <version>` (pass the version; the default is stale). `asc --help` lists GET/POST/PATCH/DELETE.
- Windows: `& "$env:LOCALAPPDATA\ShowTracker\AppStoreConnect\Invoke-ShowTrackerASC.ps1" -Path '/v1/apps/6831314463/appStoreVersions?limit=5'`; `Get-Help` on the script with `-Full` shows usage.

## Sharing the machine

- In a fresh worktree, install dependencies with `npm ci --prefer-offline --no-audit --no-fund`.
- Run checks one at a time. Lint and typecheck reuse cached results, and multi-file test suites limit concurrency.
- Reuse Metro and Convex servers for this checkout. Run `expo start` and `convex dev` in the background and stop servers you started when you finish. Each Metro server can hold 0.7–1.2 GB.
- Reserve `--clear` for suspected cache corruption. It clears Metro's shared cache across projects.
- Rebuild the native app for changes to native code, native dependencies or app configuration. Metro loads JS changes into the installed build.
- When sharing the machine, use `xcodebuild -jobs 2`. Prefer EAS or CI for full iOS archives.
