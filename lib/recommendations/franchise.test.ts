import assert from "node:assert/strict";
import test from "node:test";
import {
  continuesStory,
  franchiseLabel,
  franchiseMatches,
  franchiseReason,
  isFranchiseRelation,
  titleWithin,
  withCollection,
  type FranchiseItem,
  type FranchiseLink,
} from "./franchise";

const item = (tmdbId: number, patch: Partial<FranchiseItem> = {}): FranchiseItem => ({
  mediaType: "tv",
  tmdbId,
  title: `Title ${tmdbId}`,
  relation: "spinoff",
  posterUrl: "p",
  ...patch,
});
const link = (sourceKey: string, target: FranchiseItem): FranchiseLink => ({ sourceKey, sourceTitle: `Source ${sourceKey}`, item: target });
const row = (mediaType: "tv" | "movie" | "anime", tmdbId: number | null, status = "completed", patch = {}) => ({
  mediaType,
  tmdbId,
  status,
  watchedEpisodesCount: status === "plan_to_watch" ? 0 : 10,
  totalEpisodes: 10,
  ...patch,
});

test("each relation says what the title is, in words and on its label", () => {
  assert.equal(franchiseReason("revival", "Regular Show"), "Revival of Regular Show");
  assert.equal(franchiseReason("spinoff", "Young Sheldon"), "Spin-off of Young Sheldon");
  assert.equal(franchiseReason("continuation_movie", "Peaky Blinders"), "Continues Peaky Blinders");
  assert.equal(franchiseReason("more_seasons", "Kitchen Nightmares"), "More seasons of Kitchen Nightmares");
  assert.equal(franchiseReason("special_movie", "Family Guy"), "Special from Family Guy");
  assert.equal(franchiseReason("related_movie", "Chainsaw Man"), "Movie from Chainsaw Man");
  assert.equal(franchiseLabel("continuation_movie").label, "Sequel Movie");
  assert.equal(franchiseLabel("more_seasons").label, "More Seasons");
  assert.deepEqual(["revival", "liked", "watched", "toString"].map(isFranchiseRelation), [true, false, false, false]);
  assert.deepEqual((["sequel", "revival", "continuation_movie", "more_seasons", "spinoff", "original"] as const).map(continuesStory), [
    true, true, true, true, false, false,
  ]);
});

test("under its own series a title drops the name they share, and only that", () => {
  assert.equal(titleWithin("My Hero Academia: Heroes Rising", "My Hero Academia"), "Heroes Rising");
  assert.equal(titleWithin("Chainsaw Man - The Movie: Reze Arc", "Chainsaw Man"), "The Movie: Reze Arc");
  for (const title of ["Kitchen Nightmares", "Family Guy Presents: Blue Harvest", "Better Call Saul"]) {
    assert.equal(titleWithin(title, title.slice(0, 10)), title);
    assert.equal(titleWithin(title, title), title);
  }
});

test("nothing follows from a dropped title, and nothing in the library is suggested", () => {
  const links = [
    link("tv:1", item(10)),
    link("tv:2", item(20)),
    link("tv:3", item(30)),
    link("tv:3", item(31)),
    link("tv:3", item(32, { title: "Vigilantes", firstAired: "2025-04-07" })),
    link("tv:3", item(33)),
  ];
  const library = [
    row("tv", 1),
    row("tv", 2, "dropped"),
    row("anime", 3),
    row("tv", 30),
    // Tracked as anime, with the series' TMDB id and without one.
    row("anime", 31),
    row("anime", null, "watching", { title: "Vigilantes", year: 2025 }),
  ];
  assert.deepEqual(franchiseMatches(links, library).map((match) => match.candidate.show.tmdbId), [10, 33]);
  // Given up as anime while it is still listed as watched on TV.
  assert.deepEqual(franchiseMatches([link("tv:1", item(10))], [row("tv", 1), row("anime", 1, "dropped")]), []);
});

test("a match carries what ranking needs, and one seen lately is not rested", () => {
  const anime = item(5, { genreIds: [16, 10759], originalLanguage: "ja", rating: 8, voteCount: 40, relation: "related_movie", mediaType: "movie" });
  const [match] = franchiseMatches([link("tv:1", anime)], [], new Set(["movie:5"]));
  assert.equal(match.rested, false);
  assert.deepEqual(match.candidate.signals, { genres: ["animation", "action_adventure"], voteAverage: 8, voteCount: 40, japaneseAnimation: true });
  assert.equal(franchiseMatches([link("tv:1", anime)], [])[0].rested, true);
});

test("a movie shows its relations and its series once each, by date, without itself", () => {
  const verified = [item(2, { mediaType: "movie", relation: "continuation_movie", firstAired: "2024-01-01" }), item(1, { firstAired: "2001-01-01" })];
  const collection = [
    item(9, { mediaType: "movie", relation: "related_movie" }),
    item(2, { mediaType: "movie", relation: "related_movie", firstAired: "2024-01-01" }),
    item(1, { mediaType: "movie", relation: "related_movie", firstAired: "2010-01-01" }),
    item(7, { mediaType: "movie", firstAired: "2015-01-01" }),
  ];
  assert.deepEqual(withCollection(verified, collection, 7).map((entry) => [entry.mediaType, entry.tmdbId, entry.relation]), [
    ["tv", 1, "spinoff"],
    ["movie", 1, "related_movie"],
    ["movie", 2, "continuation_movie"],
    ["movie", 9, "related_movie"],
  ]);
});
