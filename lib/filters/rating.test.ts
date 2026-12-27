import assert from "node:assert/strict";
import test from "node:test";
import {
  aniListRatingParams, matchesRatingFilter, ratingDetail, ratingLabel, roundDisplayRating,
  spokenRating, tmdbRatingParams,
} from "./rating";
import { filterLibraryStatuses, libraryStatuses, matchesMediaFilter } from "./tracking-filters";

for (const mode of ["exact", "above"] as const) {
  test(mode + " matches the displayed decimal for every thousandth at every star", () => {
    for (let stars = 1; stars <= 10; stars++) {
      const filter = { stars, mode };
      for (let n = 0; n <= 10000; n++) {
        const score = n / 1000;
        const display = Number(score.toFixed(1));
        const expected = stars === 10 ? display >= 9.5
          : mode === "exact" ? Math.floor(display) === stars : display >= stars;
        assert.equal(matchesRatingFilter(score, filter), expected, stars + " at " + score);
      }
      for (const missing of [null, undefined, 0, -1, NaN]) {
        assert.equal(matchesRatingFilter(missing, filter), false);
        assert.equal(matchesRatingFilter(missing, null), true);
      }
    }
  });

  test(mode + " uses inclusive TMDB ranges and strict AniList comparisons", () => {
    for (let stars = 1; stars <= 10; stars++) {
      const rating = { stars, mode };
      const exact = mode === "exact" && stars < 10;
      const extreme = stars <= 3 || stars >= 9;
      const bounds = {
        vote_average_gte: stars === 10 ? 9.45 : stars - 0.05,
        ...(exact && { vote_average_lte: Number((stars + 0.949).toFixed(3)) }),
      };
      assert.deepEqual(tmdbRatingParams(rating), bounds);
      assert.deepEqual(tmdbRatingParams(rating, "movie"), { ...bounds, vote_count_gte: extreme ? 20 : 50 });
      assert.deepEqual(tmdbRatingParams(rating, "tv"), { ...bounds, vote_count_gte: extreme ? 10 : 20 });
      assert.deepEqual(aniListRatingParams(rating), {
        minScore: stars === 10 ? 94 : stars * 10 - 1,
        ...(exact && { maxScore: stars * 10 + 10 }),
      });
    }
    assert.deepEqual(tmdbRatingParams(null, "movie"), {});
    assert.deepEqual(aniListRatingParams(null), {});
  });

  test(mode + " ten is the special top band, with no plus sign", () => {
    const ten = { stars: 10, mode };
    assert.equal(matchesRatingFilter(9.44, ten), false);
    assert.equal(matchesRatingFilter(9.5, ten), true);
    assert.equal(matchesRatingFilter(10, ten), true);
    assert.equal(ratingLabel(ten), "★ 10");
    assert.equal(ratingDetail(ten), "9.5–10");
    assert.equal(spokenRating(ten), "Rated 9.5 to 10");
  });
}

test("exact 5 never includes a title displayed as 6.0", () => {
  const five = { stars: 5, mode: "exact" } as const;
  assert.equal(roundDisplayRating(5.96), 6);
  assert.equal(matchesRatingFilter(5.96, five), false);
  assert.equal(matchesRatingFilter(5.96, { ...five, stars: 6 }), true);
  assert.equal(ratingLabel(five), "★ 5");
  assert.equal(spokenRating(five), "Rated 5.0 to 5.9");
  assert.equal(ratingLabel({ ...five, mode: "above" }), "★ 5+");
});

test("Library unions status choices inside media and rating filters, preserving hidden selections", () => {
  const raw = ["watching", "completed"];
  const titles = [
    { mediaType: "tv", status: "watching", rating: 7.2 },
    { mediaType: "tv", status: "completed", rating: 7.5 },
    { mediaType: "tv", status: "paused", rating: 7.5 },
    { mediaType: "tv", status: "completed", rating: 8 },
    { mediaType: "movie", status: "completed", rating: 7.5 },
    { mediaType: "movie", status: "plan_to_watch", rating: 7.5 },
  ] as const;
  function results(media: "movie" | "tv", selected = raw) {
    const candidates = titles.filter((item) => matchesMediaFilter(item.mediaType, media)
      && matchesRatingFilter(item.rating, { stars: 7, mode: "exact" }));
    return filterLibraryStatuses(candidates, libraryStatuses(media, selected).effectiveStatuses);
  }
  assert.deepEqual(results("tv"), [titles[0], titles[1]]);
  assert.deepEqual(libraryStatuses("movie", raw).effectiveStatuses, ["completed"]);
  assert.deepEqual(results("movie"), [titles[4]]);
  assert.deepEqual(results("movie", ["watching"]), [titles[4], titles[5]]);
  assert.deepEqual(results("tv"), [titles[0], titles[1]]);
  assert.deepEqual(results("tv", []), [titles[0], titles[1], titles[2]]);
  assert.deepEqual(libraryStatuses("anime", raw).effectiveStatuses, raw);
});
