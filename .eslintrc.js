module.exports = {
  extends: ["expo"],
  overrides: [
    {
      files: ["app/**/*.{ts,tsx}", "components/**/*.{ts,tsx}"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            paths: [
              {
                name: "expo-image",
                message: "Use Image from react-native instead of expo-image in ShowTracker UI.",
              },
            ],
          },
        ],
      },
    },
    {
      // The Convex CLI rewrites convex/tsconfig.json without the @/ alias when it configures a
      // new project or local deployment, so everything bundled into Convex uses relative imports.
      // The lib/ entries are exactly the files Convex imports; `npm run test:shield` fails,
      // and prints the list to paste here, when that set changes.
      files: [
        "convex/**/*.ts",
        "lib/api/anilist.ts",
        "lib/api/auth-token.ts",
        "lib/api/cache.ts",
        "lib/api/cooldown.ts",
        "lib/api/credits.ts",
        "lib/api/error-body.ts",
        "lib/api/jikan.ts",
        "lib/api/normalize.ts",
        "lib/api/reviewed-tv.ts",
        "lib/api/tmdb.ts",
        "lib/api/tvmaze.ts",
        "lib/api/types.ts",
        "lib/image-url.ts",
        "lib/ios-update-policy.ts",
        "lib/metadata-utils.ts",
        "lib/people.ts",
        "lib/recommendations/passed.ts",
        "lib/sharing/share-link.ts",
        "lib/sharing/types.ts",
        "lib/show-route.ts",
        "lib/tracking/auto-pause.ts",
        "lib/tracking/confirmed-release.ts",
        "lib/tracking/episode-order.ts",
        "lib/tracking/history-aggregates.ts",
        "lib/tracking/home-rewatch.ts",
        "lib/tracking/home-watchlist-visibility.ts",
        "lib/tracking/initial-status.ts",
        "lib/tracking/release-matching.ts",
        "lib/tracking/reviewed-splits.ts",
        "lib/tracking/watch-stats.ts",
        "lib/tracking/watched-episode-ranges.ts",
        "lib/tracking/watchlist-episode-timing.ts",
        "lib/tracking/watchlist-notification-copy.ts",
        "lib/trailers/seen.ts",
        "lib/watching-with-others.ts",
      ],
      excludedFiles: ["convex/_generated/**"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              {
                group: ["@/**"],
                message:
                  "Code bundled into Convex must use relative imports: the Convex CLI regenerates convex/tsconfig.json without the @/ alias.",
              },
            ],
          },
        ],
      },
    },
  ],
};
