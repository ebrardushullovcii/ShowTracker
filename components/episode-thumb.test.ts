import assert from "node:assert/strict";
import test from "node:test";
import { toEpisodeThumbUrl } from "./episode-thumb";

test("rewrites TMDB w780 episode stills to w300 thumbnails", () => {
  assert.equal(
    toEpisodeThumbUrl("https://image.tmdb.org/t/p/w780/still123.jpg"),
    "https://image.tmdb.org/t/p/w300/still123.jpg"
  );
  assert.equal(
    toEpisodeThumbUrl("http://image.tmdb.org/t/p/w780/nested/still456.jpg"),
    "https://image.tmdb.org/t/p/w300/nested/still456.jpg"
  );
  assert.equal(
    toEpisodeThumbUrl("//image.tmdb.org/t/p/w780/protocol-relative.jpg"),
    "https://image.tmdb.org/t/p/w300/protocol-relative.jpg"
  );
});

test("leaves non-w780 TMDB sizes and non-TMDB URLs untouched", () => {
  assert.equal(
    toEpisodeThumbUrl("https://image.tmdb.org/t/p/w500/still123.jpg"),
    "https://image.tmdb.org/t/p/w500/still123.jpg"
  );
  assert.equal(
    toEpisodeThumbUrl("https://image.tmdb.org/t/p/original/still123.jpg"),
    "https://image.tmdb.org/t/p/original/still123.jpg"
  );
  assert.equal(
    toEpisodeThumbUrl("https://image.tmdb.org/t/p/w300/still123.jpg"),
    "https://image.tmdb.org/t/p/w300/still123.jpg"
  );
  assert.equal(
    toEpisodeThumbUrl("https://static.tvmaze.com/uploads/images/medium_landscape/1/2.jpg"),
    "https://static.tvmaze.com/uploads/images/medium_landscape/1/2.jpg"
  );
  assert.equal(
    toEpisodeThumbUrl("http://example.com/t/p/w780/still.jpg"),
    "https://example.com/t/p/w780/still.jpg"
  );
  assert.equal(toEpisodeThumbUrl(undefined), "");
  assert.equal(toEpisodeThumbUrl("   "), "");
});
