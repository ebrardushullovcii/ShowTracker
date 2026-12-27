export type RatingMode = "above" | "exact";
export type RatingFilter = { stars: number; mode: RatingMode } | null;

// Use the same rounding as the displayed score, including half-tenth ties.
export function roundDisplayRating(score: number) {
  return Number(score.toFixed(1));
}

function ratingBand({ stars, mode }: NonNullable<RatingFilter>) {
  return {
    min: stars === 10 ? 95 : stars * 10,
    max: stars === 10 || mode === "above" ? 100 : stars * 10 + 9,
  };
}

export function matchesRatingFilter(score: number | null | undefined, filter: RatingFilter) {
  if (!filter) return true;
  if (score == null || score <= 0) return false;
  const tenths = Math.round(roundDisplayRating(score) * 10);
  const { min, max } = ratingBand(filter);
  return tenths >= min && tenths <= max;
}

export function tmdbRatingParams(filter: RatingFilter, media?: "movie" | "tv") {
  if (!filter) return {};
  const { min, max } = ratingBand(filter);
  const extreme = filter.stars <= 3 || filter.stars >= 9;
  // Ask for the full rounding interval, then check the displayed score locally.
  return {
    vote_average_gte: (min * 100 - 50) / 1000,
    ...(max < 100 && { vote_average_lte: (max * 100 + 49) / 1000 }),
    ...(media && { vote_count_gte: media === "movie" ? (extreme ? 20 : 50) : (extreme ? 10 : 20) }),
  };
}

export function aniListRatingParams(filter: RatingFilter) {
  if (!filter) return {};
  const { min, max } = ratingBand(filter);
  // AniList's greater and lesser comparisons are strict, on an integer scale.
  return { minScore: min - 1, ...(max < 100 && { maxScore: max + 1 }) };
}

export function ratingLabel(filter: RatingFilter) {
  if (!filter) return "Any rating";
  return `★ ${filter.stars}${filter.mode === "above" && filter.stars < 10 ? "+" : ""}`;
}

export function ratingDetail(filter: RatingFilter) {
  if (!filter) return "Slide or tap to choose";
  if (filter.stars === 10) return "9.5–10";
  return filter.mode === "above"
    ? `${filter.stars}.0 and higher`
    : `${filter.stars}.0 – ${filter.stars}.9`;
}

export function spokenRating(filter: RatingFilter) {
  return filter ? "Rated " + ratingDetail(filter).replace(/ *– */, " to ") : "Any rating";
}
