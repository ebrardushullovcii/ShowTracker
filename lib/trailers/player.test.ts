import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import vm from "node:vm";
import { barePlayerScript } from "@/lib/trailers/bare-player";
import { brokenPlayerScript } from "@/lib/trailers/broken-player";
import { clockLabel, getTrailerLayout, releaseLabel, TRAILER_INFO_ROOM, TRAILER_INFO_ROOM_WIDE } from "@/lib/trailers/layout";
import {
  PLAYER_ERROR_TIMEOUT,
  PLAYER_ERROR_UNREACHABLE,
  buildTrailerPlayerDocument,
  isVideoSpecificError,
  parseTrailerPlayerMessage,
  trailerPlayerCommandMessage,
  trailerPlayerCommandScript,
  type TrailerPlayerCommand,
  type TrailerPlayerConfig,
  type TrailerPlayerMessage,
} from "@/lib/trailers/player-document";
import {
  ACCOUNT_SEEN_LIMIT,
  SEEN_TRAILERS_LIMIT,
  SEEN_TRAILERS_MAX_AGE_DAYS,
  dayNumber,
  decodeSeenTrailers,
  encodeSeenTrailers,
  mergeSeenTrailers,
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

test("messages say which video they are about, and a credit needs a title and a channel", () => {
  const tag = "showtracker-trailer";
  assert.deepEqual(parseTrailerPlayerMessage({ tag, type: "state", state: 1, video: "xe_5-NJqp_8" }), {
    type: "state",
    state: 1,
    video: "xe_5-NJqp_8",
  });
  assert.deepEqual(parseTrailerPlayerMessage({ tag, type: "credit", title: "Official Trailer", channel: "Studio" }), {
    type: "credit",
    title: "Official Trailer",
    channel: "Studio",
  });
  assert.equal(parseTrailerPlayerMessage({ tag, type: "credit", title: "Official Trailer" }), null);
});

const FIRST = "xe_5-NJqp_8";
const SECOND = "U2Qp5pL3ovA";

/** Runs the player page against a stand-in for YouTube's player, with time under the test's control. */
function openPage(t: TestContext, config: Partial<TrailerPlayerConfig> = {}, comesUp = true) {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: 1_000_000 });
  const html = buildTrailerPlayerDocument({ videoKey: FIRST, origin: "https://example.com", playing: true, muted: false, ...config });
  const calls: [string, unknown?][] = [];
  const messages: TrailerPlayerMessage[] = [];
  const scripts: { src?: string; onerror?: () => void }[] = [];
  const at = { time: 0, rate: 1, credit: { video_id: "", title: "", author: "" } };
  let events: Record<string, (event?: { data: number }) => void> = {};
  const call = (name: string) => (value?: unknown) => {
    calls.push(value === undefined ? [name] : [name, value]);
  };
  class Player {
    constructor(_id: string, options: { videoId: string; events: typeof events }) {
      calls.push(["create", options.videoId]);
      events = options.events;
    }
    loadVideoById = call("load");
    cueVideoById = call("cue");
    playVideo = call("play");
    pauseVideo = call("pause");
    seekTo = call("seek");
    mute = call("mute");
    unMute = call("unmute");
    loadModule = call("captions on");
    unloadModule = call("captions off");
    getPlaybackRate = () => at.rate;
    setPlaybackRate = (rate: number) => {
      at.rate = rate;
      calls.push(["rate", rate]);
    };
    getCurrentTime = () => at.time;
    getDuration = () => 100;
    getVideoData = () => at.credit;
  }
  const window: Record<string, unknown> = {
    addEventListener() {},
    ReactNativeWebView: {
      postMessage(text: string) {
        const message = parseTrailerPlayerMessage(text);
        if (message) messages.push(message);
      },
    },
  };
  const script = /<script>([\s\S]*)<\/script>/.exec(html);
  assert.ok(script);
  vm.runInNewContext(script[1], {
    window,
    YT: { Player },
    document: { createElement: () => ({}), head: { appendChild: (node: object) => scripts.push(node) } },
    setTimeout: (run: () => void, ms: number) => setTimeout(run, ms),
    clearTimeout: (timer: NodeJS.Timeout) => clearTimeout(timer),
    setInterval: (run: () => void, ms: number) => setInterval(run, ms),
    clearInterval: (timer: NodeJS.Timeout) => clearInterval(timer),
    Date: { now: () => Date.now() },
  });
  const page = {
    calls,
    messages,
    scripts,
    at,
    arrive() {
      (window.onYouTubeIframeAPIReady as () => void)();
      events.onReady();
    },
    state: (state: number) => events.onStateChange({ data: state }),
    error: (code: number) => events.onError({ data: code }),
    order: (command: TrailerPlayerCommand) => (window.__trailer as (command: TrailerPlayerCommand) => void)(command),
    /** What the player was told since the last time this was asked. */
    told: () => JSON.parse(JSON.stringify(calls.splice(0))) as typeof calls,
    heard: () => messages.splice(0),
    /** Time passes in steps, as the clock jumps to the end of each. */
    wait(ms: number) {
      for (let passed = 0; passed < ms; passed += 250) t.mock.timers.tick(250);
    },
  };
  if (comesUp) {
    page.arrive();
    page.told();
    page.heard();
  }
  return page;
}

test("a running player takes the next video without being built again", (t) => {
  const page = openPage(t);
  page.state(1);
  page.told();
  page.order({ load: { videoKey: SECOND, playing: false, muted: false } });
  // Not its turn yet: made ready, not played.
  assert.deepEqual(page.told().filter(([name]) => ["create", "load", "cue", "play"].includes(name)), [
    ["cue", { videoId: SECOND, startSeconds: 0 }],
  ]);
  page.order("play");
  assert.ok(page.told().some(([name]) => name === "play"));
  // One wanted on screen right away plays at once, from where it was left.
  page.order({ load: { videoKey: FIRST, playing: true, muted: false, start: 12.5 } });
  assert.deepEqual(page.told().find(([name]) => name === "load"), ["load", { videoId: FIRST, startSeconds: 12.5 }]);
});

test("what the player reports is told apart by video, and one refused video does not spoil the next", (t) => {
  const page = openPage(t);
  page.error(150);
  page.order({ load: { videoKey: SECOND, playing: true, muted: true } });
  page.state(1);
  assert.deepEqual(page.heard(), [
    { type: "error", code: 150, video: FIRST },
    { type: "state", state: 1, video: SECOND },
  ]);
  assert.ok(page.told().some(([name]) => name === "mute"));
});

test("a video asked for while the player is still coming up is the one it shows", (t) => {
  const page = openPage(t, {}, false);
  page.order({ load: { videoKey: SECOND, playing: true, muted: false } });
  page.arrive();
  assert.deepEqual(page.told()[0], ["create", SECOND]);
});

test("a player that could not be fetched is fetched again for the next video", (t) => {
  const page = openPage(t, {}, false);
  page.scripts[0].onerror?.();
  assert.deepEqual(page.heard().at(-1), { type: "error", code: PLAYER_ERROR_UNREACHABLE, video: FIRST });
  page.order({ load: { videoKey: SECOND, playing: true, muted: false } });
  assert.equal(page.scripts.length, 2);
});

test("after a jump the time never goes back to where it came from", (t) => {
  const page = openPage(t);
  page.at.time = 15;
  page.state(1);
  page.wait(500);
  page.heard();
  page.order("seek:60");
  page.wait(500);
  assert.deepEqual(page.heard(), []);
  page.at.time = 60.2;
  page.wait(500);
  assert.deepEqual(page.heard(), [{ type: "progress", time: 60.2, duration: 100, video: FIRST }]);
  // A jump the player never makes does not stop the clock for good.
  page.order("seek:90");
  page.wait(2000);
  assert.ok(page.heard().length > 0);
});

test("double speed lasts as long as it is asked for and does not reach the next trailer", (t) => {
  const page = openPage(t);
  page.state(1);
  page.order("rate:2");
  assert.equal(page.at.rate, 2);
  page.order("rate:1");
  assert.equal(page.at.rate, 1);
  page.order("rate:2");
  page.order({ load: { videoKey: SECOND, playing: true, muted: false } });
  assert.equal(page.at.rate, 1);
});

test("the credit is passed on when YouTube knows it, and again when the channel follows", (t) => {
  const page = openPage(t);
  page.state(3);
  page.at.credit = { video_id: FIRST, title: "Official Trailer", author: "" };
  page.state(3);
  page.at.credit = { video_id: FIRST, title: "Official Trailer", author: "Studio" };
  page.state(1);
  page.state(2);
  assert.deepEqual(page.heard().filter(({ type }) => type === "credit"), [
    { type: "credit", title: "Official Trailer", channel: "", video: FIRST },
    { type: "credit", title: "Official Trailer", channel: "Studio", video: FIRST },
  ]);
});

test("a player that has the video and never shows it is reported as broken", (t) => {
  t.mock.timers.enable({ apis: ["setInterval", "Date"], now: 1_000_000 });
  const video = { paused: false, readyState: 1, currentTime: 30, from: 30, to: 30 };
  const heard: unknown[] = [];
  const run = (hostname: string) =>
    vm.runInNewContext(brokenPlayerScript, {
      location: { hostname },
      Date: { now: () => Date.now() },
      setInterval: (tick: () => void, ms: number) => setInterval(tick, ms),
      window: { webkit: { messageHandlers: { ReactNativeWebView: { postMessage: (text: string) => heard.push(parseTrailerPlayerMessage(text)) } } } },
      document: {
        querySelector: () => ({ ...video, buffered: { length: 1, start: () => video.from, end: () => video.to } }),
        getElementById: () => ({ getVideoData: () => ({ video_id: FIRST }) }),
      },
    });
  const wait = (ms: number) => {
    for (let passed = 0; passed < ms; passed += 200) t.mock.timers.tick(200);
  };
  run("example.com");
  run("www.youtube.com");
  // A slow connection: it waits because there is nothing to play yet.
  video.to = 31;
  wait(30_000);
  // It has plenty, but nobody asked it to play.
  Object.assign(video, { to: 49, paused: true });
  wait(5000);
  // Asked to play, a healthy one shows its first picture right away.
  Object.assign(video, { paused: false });
  wait(400);
  Object.assign(video, { readyState: 4 });
  wait(5000);
  assert.deepEqual(heard, []);
  Object.assign(video, { readyState: 1 });
  wait(1200);
  assert.deepEqual(heard, [{ type: "stalled", video: FIRST }]);
});

/** Runs the script that hides YouTube's buttons in a frame of the given site. */
function openFrame(t: TestContext, hostname: string) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const attributes = new Set<string>();
  const styles: { textContent: string; parentNode?: object }[] = [];
  const ad = { state: -1 };
  vm.runInNewContext(barePlayerScript, {
    location: { hostname },
    setInterval: (run: () => void, ms: number) => setInterval(run, ms),
    document: {
      documentElement: {
        hasAttribute: (name: string) => attributes.has(name),
        toggleAttribute: (name: string, on: boolean) => (on ? attributes.add(name) : attributes.delete(name)),
        removeAttribute: (name: string) => attributes.delete(name),
      },
      head: {
        appendChild(style: (typeof styles)[number]) {
          style.parentNode = this;
          styles.push(style);
        },
      },
      createElement: () => ({ textContent: "" }),
      addEventListener() {},
      getElementById: () => ({ getAdState: () => ad.state }),
    },
  });
  return { attributes, styles, ad };
}

test("YouTube's buttons are hidden in its own frame only, and come back while an ad plays", (t) => {
  const frame = openFrame(t, "www.youtube.com");
  assert.equal(frame.styles.length, 1);
  assert.ok(frame.attributes.has("data-bare"));
  frame.ad.state = 1;
  t.mock.timers.tick(300);
  assert.equal(frame.attributes.has("data-bare"), false);
  frame.ad.state = -1;
  t.mock.timers.tick(300);
  assert.ok(frame.attributes.has("data-bare"));
});

test("hiding never touches another site, the picture, its captions or a message from YouTube", (t) => {
  assert.equal(openFrame(t, "youtube.com.example.net").styles.length, 0);
  t.mock.timers.reset();
  const [{ textContent }] = openFrame(t, "www.youtube.com").styles;
  const selectors = textContent.slice(0, textContent.indexOf("{")).split(",");
  // Every rule depends on the mark that is taken away during an ad.
  assert.ok(selectors.every((selector) => selector.startsWith("html[data-bare] ")));
  assert.doesNotMatch(textContent, /video-stream|html5-video|movie_player|caption|error|ytp-ad|#player/);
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

test("a phone held sideways shows nothing but the picture, as large as it goes", () => {
  // An iPhone with room beside the picture, one without, and a tall browser bar.
  for (const [width, height] of [[874, 402], [667, 375], [844, 316]]) {
    const { frame, sideways, wide, side, top, bottom } = getTrailerLayout({ width, height, top: 111, bottom: 84, sideways: true });
    assert.deepEqual([sideways, wide, side, top, bottom], [true, false, null, 0, 0]);
    assert.ok(Math.abs(frame.width / frame.height - 16 / 9) < 0.01);
    assert.ok(frame.width === width || frame.height === height);
    assert.ok(frame.left >= 0 && frame.top >= 0 && frame.width <= width && frame.height <= height);
    assert.ok(Math.abs(frame.left * 2 + frame.width - width) <= 1);
  }
});

test("on a wide window the frame grows with the height and leaves room for the text", () => {
  const layout = getTrailerLayout({ width: 1356, height: 900, top: 52, bottom: 24 });
  assert.equal(layout.floating, true);
  assert.equal(layout.wide, true);
  assert.ok(layout.column > 900 && layout.column <= 1120);
  assert.ok(layout.top + layout.frame.height + TRAILER_INFO_ROOM_WIDE + layout.bottom <= layout.height);
  assert.equal(layout.side, null);
});

test("a low browser window puts the words beside the picture", () => {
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

test("two devices end up with the same list, and each learns only what is new to it", () => {
  const now = 20_000 * 86_400_000;
  const phone = new Map([["movie:1", 19_990], ["movie:2", 20_000]]);
  const website = new Map([["movie:1", 19_998], ["tv:3", 19_999]]);
  const account = new Map(phone);
  assert.deepEqual(mergeSeenTrailers(account, website), ["movie:1", "tv:3"]);
  assert.deepEqual(mergeSeenTrailers(phone, account), ["movie:1", "tv:3"]);
  assert.deepEqual(mergeSeenTrailers(website, account), ["movie:2"]);
  assert.deepEqual([...phone].sort(), [...website].sort());
  // Telling it again changes nothing.
  assert.deepEqual(mergeSeenTrailers(account, website), []);

  // The account has room for what several devices watch in three weeks. A device keeps the newest.
  const many = new Map(Array.from({ length: 1000 }, (_, i) => [`movie:${i + 1}`, 20_000 - (i % 20)] as const));
  assert.equal(decodeSeenTrailers(encodeSeenTrailers(many, ACCOUNT_SEEN_LIMIT), now).size, ACCOUNT_SEEN_LIMIT);
  assert.equal(decodeSeenTrailers(encodeSeenTrailers(many), now).size, SEEN_TRAILERS_LIMIT);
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
