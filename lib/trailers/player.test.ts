import assert from "node:assert/strict";
import test from "node:test";
import { FULL_BAR, clockLabel, getTrailerLayout, releaseLabel, TRAILER_INFO_ROOM, TRAILER_INFO_ROOM_WIDE } from "@/lib/trailers/layout";
import {
  PLAYER_ERROR_TIMEOUT,
  PLAYER_ERROR_UNREACHABLE,
  buildTrailerPlayerDocument,
  isVideoSpecificError,
  parseTrailerPlayerMessage,
  trailerPlayerCommandMessage,
  trailerPlayerCommandScript,
} from "@/lib/trailers/player-document";
import {
  SEEN_TRAILERS_LIMIT,
  SEEN_TRAILERS_MAX_AGE_DAYS,
  dayNumber,
  decodeSeenTrailers,
  encodeSeenTrailers,
} from "@/lib/trailers/seen";

const DAY = 86_400_000;

test("the player page embeds the video inline, without controls, under the given origin", () => {
  const html = buildTrailerPlayerDocument({
    videoKey: "xe_5-NJqp_8",
    origin: "https://showtrackerapp.netlify.app",
    playing: false,
    muted: true,
  });
  assert.match(html, /"videoKey":"xe_5-NJqp_8"/);
  assert.match(html, /"origin":"https:\/\/showtrackerapp\.netlify\.app"/);
  assert.match(html, /playsinline: 1/);
  assert.match(html, /controls: 0/);
  // A cued page must not start by itself: only the page on screen plays.
  assert.match(html, /autoplay: 0/);
  assert.match(html, /https:\/\/www\.youtube\.com\/iframe_api/);
});

test("the player page refuses anything that is not a YouTube id", () => {
  for (const videoKey of ["", "short", `"});alert(1);//`, "</script><script>"]) {
    assert.throws(() => buildTrailerPlayerDocument({ videoKey, origin: "https://example.com", playing: true, muted: false }));
  }
});

test("a page's settings cannot close the script they are written into", () => {
  const html = buildTrailerPlayerDocument({
    videoKey: "xe_5-NJqp_8",
    origin: "https://example.com/</script><script>alert(1)</script>",
    playing: true,
    muted: false,
  });
  assert.equal(html.split("</script>").length, 2);
});

test("player messages are read from text or objects and anything else is ignored", () => {
  const tag = "showtracker-trailer";
  assert.deepEqual(parseTrailerPlayerMessage(JSON.stringify({ tag, type: "ready" })), { type: "ready" });
  assert.deepEqual(parseTrailerPlayerMessage({ tag, type: "state", state: 1 }), { type: "state", state: 1 });
  assert.deepEqual(parseTrailerPlayerMessage({ tag, type: "error", code: 150 }), { type: "error", code: 150 });
  assert.deepEqual(parseTrailerPlayerMessage({ tag, type: "progress", time: 3, duration: 30 }), {
    type: "progress",
    time: 3,
    duration: 30,
  });
  assert.equal(parseTrailerPlayerMessage({ tag, type: "progress", time: 3, duration: 0 }), null);
  assert.equal(parseTrailerPlayerMessage({ tag, type: "state" }), null);
  // YouTube's own frame talks on the same channel.
  assert.equal(parseTrailerPlayerMessage('{"event":"onStateChange","info":1}'), null);
  assert.equal(parseTrailerPlayerMessage("not json"), null);
  assert.equal(parseTrailerPlayerMessage(null), null);
});

test("orders reach the page the same way on the web and in a web view", () => {
  assert.deepEqual(JSON.parse(trailerPlayerCommandMessage("pause")), { tag: "showtracker-trailer", command: "pause" });
  assert.equal(trailerPlayerCommandScript("seek:12.5"), 'window.__trailer&&window.__trailer("seek:12.5");true;');
  assert.equal(trailerPlayerCommandScript("unmute"), 'window.__trailer&&window.__trailer("unmute");true;');
});

test("a blocked or removed video is worth another video, a player that never loaded is not", () => {
  for (const code of [2, 5, 100, 101, 150, 153]) assert.equal(isVideoSpecificError(code), true);
  assert.equal(isVideoSpecificError(PLAYER_ERROR_UNREACHABLE), false);
  assert.equal(isVideoSpecificError(PLAYER_ERROR_TIMEOUT), false);
});

test("on a phone the frame spans the screen and the key art fills everything under it", () => {
  const layout = getTrailerLayout({ width: 390, height: 844, top: 99, bottom: 84 });
  assert.deepEqual(layout.frame, { left: 0, top: 99, width: 390, height: 219 });
  assert.equal(layout.floating, false);
  assert.equal(layout.wide, false);
  assert.ok(layout.frame.top + layout.frame.height + TRAILER_INFO_ROOM + layout.bottom <= layout.height);
  assert.equal(layout.poster.top, 318);
  assert.ok(layout.poster.top + layout.poster.height >= layout.height);
  // Covering the page before the trailer starts, it reaches every edge.
  assert.ok(layout.poster.height * layout.poster.coverScale >= layout.height);
  assert.ok(layout.poster.coverScale >= 1);
});

test("turned on its side the picture fills the screen between the camera and its buttons", () => {
  const { turned, turnedBar, height, width } = getTrailerLayout({ width: 390, height: 844, top: 99, bottom: 84, inset: 47 });
  // The box is given before the turn, which goes around its centre.
  const middle = turned.top + turned.height / 2;
  assert.ok(middle - turned.width / 2 >= 47);
  assert.ok(middle + turned.width / 2 <= turnedBar);
  assert.equal(turnedBar + FULL_BAR, height - 84);
  assert.equal(turned.left + turned.width / 2, width / 2);
  assert.ok(turned.height > 370 && turned.height <= width);
  assert.ok(Math.abs(turned.width / turned.height - 16 / 9) < 0.01);
});

test("on a wide window the frame grows with the height and leaves room for the text", () => {
  const layout = getTrailerLayout({ width: 1356, height: 900, top: 52, bottom: 24 });
  assert.equal(layout.floating, true);
  assert.equal(layout.wide, true);
  assert.ok(layout.column > 900 && layout.column <= 1120);
  assert.ok(layout.top + layout.frame.height + TRAILER_INFO_ROOM_WIDE + layout.bottom <= layout.height);
  assert.equal(layout.side, null);
});

test("a phone held sideways puts the words beside the picture", () => {
  const { frame, side, wide, height } = getTrailerLayout({ width: 844, height: 316, top: 52, bottom: 4 });
  assert.equal(wide, false);
  assert.ok(frame.top + frame.height < height);
  assert.ok(side && side.left > frame.left + frame.width && side.left + side.width <= 844);
});

test("release labels say when a title is still to come, more exactly the closer it is", () => {
  const now = Date.UTC(2026, 11, 22);
  assert.equal(releaseLabel("2024-03-01", now), "2024");
  assert.equal(releaseLabel("2026-12-22", now), "Out now");
  assert.equal(releaseLabel("2026-12-01", now, "tv"), "New series");
  assert.equal(releaseLabel("2026-12-01", now, "returning"), "Out now");
  assert.equal(releaseLabel("2026-12-25", now), "Coming Dec 25");
  assert.equal(releaseLabel("2027-06-18", now), "Coming Jun 2027");
  assert.equal(releaseLabel("2028-05-01", now), "Coming 2028");
  assert.equal(releaseLabel("", now), null);
  assert.equal(releaseLabel("soon", now), null);
  assert.equal(releaseLabel("2026-13-40", now), null);
});

test("trailer times read like a clock", () => {
  assert.deepEqual([0, 9.7, 75, 151].map(clockLabel), ["0:00", "0:09", "1:15", "2:31"]);
});

test("the seen list survives a round trip and forgets old entries", () => {
  const now = 20_000 * DAY + 5;
  const today = dayNumber(now);
  const seen = new Map([
    ["movie:1003596", today],
    ["tv:456", today - 3],
    ["tv:9", today - SEEN_TRAILERS_MAX_AGE_DAYS - 1],
    ["anime:5", today],
  ]);
  const text = encodeSeenTrailers(seen);
  assert.equal(text.split(",").length, 3);
  assert.deepEqual([...decodeSeenTrailers(text, now)], [["movie:1003596", today], ["tv:456", today - 3]]);
  assert.deepEqual([...decodeSeenTrailers("garbage,,m12.zz!,t7", now)], []);
  assert.deepEqual([...decodeSeenTrailers(null, now)], []);
});

test("the seen list keeps the newest entries and stays small enough to store", () => {
  const today = dayNumber(20_000 * DAY);
  const seen = new Map<string, number>();
  for (let id = 1; id <= SEEN_TRAILERS_LIMIT + 50; id += 1) seen.set(`movie:${1_000_000 + id}`, today - (id % 20));
  const text = encodeSeenTrailers(seen);
  const kept = decodeSeenTrailers(text, 20_000 * DAY);
  assert.equal(kept.size, SEEN_TRAILERS_LIMIT);
  assert.ok(text.length < 2048, `stored text is ${text.length} bytes`);
  assert.ok([...kept.values()].every((day) => day >= today - 15));
});
