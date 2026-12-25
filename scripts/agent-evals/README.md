# History to evals

Run `npm run agent:evals` to replay failures from the ShowTracker history audit.
The harness copies source into a temporary directory, links the current dependencies,
runs the test stage of `npm run check` on a clean control, then introduces one defect
at a time. A mutation must fail the expected check. The harness cleans up the copy.
Guidance checks only establish that the instructions are present.

- `npm run agent:evals -- --list` lists cases and their historical frequency.
- `npm run agent:evals -- --only home-logic-regression-is-stopped` focuses on visibility and schedule signals.
- `npm run agent:evals -- --ref origin/main` scores a trusted local revision with today's harness and installed dependencies.
- `npm run agent:evals -- --tooling-only --base origin/main` also checks the diff for runtime changes.

`npm run check` runs the original guardrails, the Convex and tooling tests
(`test:shield`) and the Home suite (`test:watchlist`). EAS post-install keeps
the original guardrails and account tests. It skips both new suites.

## Working on Home

`npm run watchlist:zone` reports branch and working tree changes that can affect Home.
Use `-- --all` to list the zone or pass specific paths after `--`. The scan follows
static imports and known schedule writers. Verify ordering and visibility in the app
for intentional changes, including episodes that have yet to air and stale signals
for caught-up shows. Use `npm run test:watchlist -- --list` to inspect test selection.

## Convex callers

`npm run convex:api` compares the compiler's public argument and result types with
the recorded signatures, including nested fields. A question mark marks optional
keys. Caller ranges record first and last app versions observed in Git history.
Widget and job calls use string references. An empty caller list gives no evidence
that an endpoint can be removed. SDK sign-in actions are tracked separately.

Use `npm run convex:api -- --update` to record compatible additions. Review the diff.
The updater refuses removed endpoints, new required inputs, changed field types and
dropped fields. Keep the existing endpoint and add a versioned one for breaking changes.
The check sees static types. Changes hidden by casts or changes in meaning need
behavioral tests. It cannot establish which builds remain installed.

`npm run convex:schema -- feedProjections` lists actual indexes in field order.
`npm run cli:safety -- 'eas credentials'` checks a command string for known traps
without executing it. This helper is advisory and does not parse shell syntax.
