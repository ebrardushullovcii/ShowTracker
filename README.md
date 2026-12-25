# ShowTracker

A TV, anime and movie tracker with episode progress, watchlists, release schedules, custom lists, TV Time import and watch statistics. Built with Expo, React Native and Convex.

**[Open ShowTracker](https://showtrackerapp.netlify.app)** in the browser. The same Expo codebase targets iOS and Android.

<img src="public/landing/reel-watchlist.jpg" alt="ShowTracker home watchlist, showing progress and remaining episodes" width="300">

_The home watchlist. More views: [episode tracking](public/landing/reel-tracking.jpg) · [watch statistics](public/landing/reel-stats.jpg)._

## Features

- Discover trending TV, anime, and movies.
- Search across supported media types.
- Track episode, season, full-show, and movie watch state.
- Manage Home watchlist surfaces with released/unwatched counts.
- View tracked-show schedule and upcoming episode projections.
- Create custom lists and inspect profile/watch statistics.
- Import tracked data and repair stale tracking state with bounded tools.

## How it is built

One Expo codebase targets web, iOS and Android. Convex stores and syncs user data. Provider clients normalize TMDB, TVMaze, AniList and Jikan data before it reaches the screens.

### Tech stack

- **Runtime**: Expo SDK 54, React 19, React Native 0.81, React Native Web 0.21
- **Routing**: Expo Router 6
- **Language**: TypeScript 5.9 in strict mode
- **Styling**: NativeWind 4
- **Backend**: Convex with Convex Auth
- **Client state**: Convex realtime data and local React state
- **Providers**: TMDB, TVMaze, AniList, and Jikan/MAL fallback

## Building from source

Install Node.js/npm and use your own Convex project and provider credentials. Use the variable names in [.env.example](.env.example); keep your values in local environment files.

```bash
npm install
```

Run the backend in one terminal and complete Convex's setup prompts:

```bash
npx convex dev
```

Once the deployment URL is configured, start Expo in a second terminal:

```bash
npm run start:web
```

## iOS releases

The `testflight` and `app-store` profiles in [eas.json](eas.json) use the EAS `production` environment and remote iOS signing credentials. The environment must contain the public provider and Convex settings used by the live website.

EAS runs lint, TypeScript and the account-deletion tests on its build worker before compiling the app. Use cloud builds for releases to avoid running native compilation on the local machine.

The standalone `production` profile uses an untracked `credentials.json` file and an App Store provisioning profile for the bundle identifier in [app.json](app.json). Keep signing files and passwords outside the repository. Expo generates the native `ios/` and `android/` folders.

```bash
npx eas-cli build --platform ios --profile production
npx eas-cli submit --platform ios --profile production
```

Expo increments the iOS build number for both release and TestFlight builds. Set the public version in `app.json` when preparing a new release.

App changes merged into `main` build for TestFlight, including changes under `convex/` that the app can import. Documentation, CI and scripts alone skip the build. A newer push cancels the previous push build. Manual releases keep their place in the signing queue.

Before reserving a Mac, [preflight](scripts/ci/testflight-preflight.mjs) checks the release configuration and required credentials on Linux. If Apple has already approved the version in `app.json` or a higher one, the run stops and suggests a version bump. An unavailable App Store Connect API or a 403 produces a warning and the build continues. The signing job restores no caches. If GitHub never assigns an `xcode-27` runner, the workflow retries once while the commit is still the tip of `main`.

To upload a public release candidate, open **Actions → Upload iOS to App Store Connect → Run workflow**, select `main` and check **Build for App Review using the production update channel**. The workflow runs `eas build --local` on the `xcode-27` runner and verifies the app and widget both use iOS SDK 27 or later. It checks the signed archive's bundle ID, version, update channel, Expo project and production Convex URL. Its `testflight` GitHub environment holds `EXPO_TOKEN`, the `ASC_TESTFLIGHT_KEY_ID` variable, and `ASC_TESTFLIGHT_PRIVATE_KEY` for a ShowTracker-scoped individual Apple API key.

Apple processes uploads before they appear in TestFlight. Public App Store release uses a separate review submission.

Starting with 0.1.5, TestFlight builds check the `testflight` Expo Update channel on launch. A downloaded update takes effect on the next cold launch. For a compatible JavaScript or asset change, publish from the intended commit with `npx eas-cli@27.10.0 update --channel testflight --platform ios --environment production --message "Describe the change"`. Use `npx eas-cli@27.10.0 update:rollback` to select the TestFlight channel and return to a previous update or the embedded build.

The app version is the update runtime. Bump it and build a new binary when changing native code, native dependencies or permissions. For App Review, select the build whose workflow summary confirms the `production` channel.

### iOS update prompts

The prompt is off by default. Only configure it after confirming the release is available in the App Store. Set the Convex production variable `IOS_UPDATE_POLICY` to `{"latest":"0.1.8"}` to offer that version. Later dismisses the offer for that version. For a breaking change, `{"latest":"0.1.9","minimum":"0.1.8"}` requires an update below 0.1.8 and leaves the choice to users on 0.1.8. These are example versions.

Run `npx convex env remove IOS_UPDATE_POLICY --prod` to turn prompts off. Invalid settings, disconnection or an unverified App Store release for the device's storefront and iOS version leave the app usable. Keep older clients compatible during rollout, including builds without this feature. This prompt guides users and cannot enforce server compatibility.

## Checks

[CI](.github/workflows/ci.yml) runs lint, both TypeScript projects, unit tests and regression evals in parallel on GitHub-hosted Linux for pull requests and pushes to `main`. PR jobs use read-only permissions and no signing secrets.

Run `node scripts/ci/run-tests.mjs` to validate offline schedule fixtures, run the guardrail, shield and Home Watchlist suites, then run every remaining unit test discovered by `npm test`. This includes [workflow security checks](scripts/ci/workflows.test.mjs). Run `npm run agent:evals` separately to replay regressions. The Playwright profile stats suite needs a running app and seeded data.

`npm run check` runs lint, both TypeScript projects, guardrails, the shield and Home Watchlist tests one after another.

In a fresh checkout, run `npm run schedule-confidence:validate` before `npm run test:schedule-confidence`. It builds and checks the local fixture database used by the release timing tests. See [package.json](package.json) for the Convex I/O and TV Time import suites. Live-provider validation and browser inspection run separately.

## Contributing

Create a focused branch, open or update a PR, merge to `main` once checks pass, and verify the live Netlify deployment. Keep user-owned synced data in Convex, and add an ADR for any change that can affect watchlist, schedule, release availability, provider matching, or projection behavior.

## License

The source is public on GitHub. It has no open-source licence.
