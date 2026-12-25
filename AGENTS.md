# ShowTracker

Expo + Convex tracker. Run `npm run check` (`lint`, `typecheck`, then `test:guardrails`). Never push directly to `main`; bug reports ship via PR + production deploy unless scoped read-only/local.

## Sharing the machine

- In a fresh worktree, install dependencies with `npm ci --prefer-offline --no-audit --no-fund`.
- Run checks one at a time. Lint and typecheck reuse cached results, and multi-file test suites limit concurrency.
- Reuse Metro and Convex servers for this checkout. Stop servers you started when you finish. Each Metro server can hold 0.7–1.2 GB.
- Reserve `--clear` for suspected cache corruption. It clears Metro's shared cache across projects.
- Rebuild the native app for changes to native code, native dependencies or app configuration. Metro loads JS changes into the installed build.
- When sharing the machine, use `xcodebuild -jobs 2` and `npm run ui:inspect:quick`. Prefer EAS or CI for full iOS archives.
