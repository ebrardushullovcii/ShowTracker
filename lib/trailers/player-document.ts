import { isYoutubeKey } from "./pick";

/**
 * The page YouTube's embedded player runs in.
 *
 * YouTube gives apps no video stream, only its embedded player, so "playing a
 * trailer in the app" means hosting that player. The same page is used on
 * every platform: inside a WebView on iOS and Android, inside an iframe on the
 * web. It reports what the player is doing and takes orders: play, pause, mute,
 * unmute, seek, change speed, and show another video. A new player takes seconds
 * to come up. One that is already running shows the next video in a fraction of
 * a second, so a host keeps its player and gives it the next video.
 *
 * YouTube rejects embeds that arrive without a web origin ("Error 153"), so the
 * host must load this page from a real https origin and pass the same value
 * here as `origin`.
 */
export const TRAILER_PLAYER_ORIGIN = "https://showtrackerapp.netlify.app";

export type TrailerPlayerConfig = {
  videoKey: string;
  origin: string;
  /** Desired state at load. Later changes arrive as commands. */
  playing: boolean;
  muted: boolean;
  /** Keep captions with the sound on: the trailer may not be in the viewer's language. */
  captionsWithSound?: boolean;
  /** The second to begin at. A trailer that was interrupted goes on from there. */
  start?: number;
};

/** Another video for a player that is already running. */
export type TrailerPlayerLoad = Omit<TrailerPlayerConfig, "origin">;

/** `seek:12.5` moves to that second. `rate:2` plays at double speed. */
export type TrailerPlayerCommand =
  | "play"
  | "pause"
  | "mute"
  | "unmute"
  | `seek:${number}`
  | `rate:${number}`
  | { load: TrailerPlayerLoad };

/** `video` is the one the player was showing: it can still report on the last one after an order for the next. */
export type TrailerPlayerMessage = { video?: string } & TrailerPlayerEvent;

type TrailerPlayerEvent =
  | { type: "boot" }
  | { type: "ready" }
  /** YouTube player states: -1 unstarted, 0 ended, 1 playing, 2 paused, 3 buffering, 5 cued. */
  | { type: "state"; state: number }
  | { type: "progress"; time: number; duration: number }
  /** What the video is called on YouTube and whose it is. */
  | { type: "credit"; title: string; channel: string }
  /** The browser refused to start playback with sound. */
  | { type: "blocked" }
  /** The player is broken (see `broken-player.ts`). Only a new one helps. */
  | { type: "stalled" }
  | { type: "error"; code: number };

/** The player script could not be fetched at all (offline, or blocked). */
export const PLAYER_ERROR_UNREACHABLE = -1;
/** The player did not come up in time. It may still arrive. */
export const PLAYER_ERROR_TIMEOUT = -2;

export const MESSAGE_TAG = "showtracker-trailer";

export function parseTrailerPlayerMessage(data: unknown): TrailerPlayerMessage | null {
  let value = data;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object") return null;
  const message = value as Record<string, unknown>;
  if (message.tag !== MESSAGE_TAG) return null;
  const about = typeof message.video === "string" ? { video: message.video } : null;
  switch (message.type) {
    case "boot":
    case "ready":
    case "blocked":
    case "stalled":
      return { type: message.type, ...about };
    case "state":
      return typeof message.state === "number" ? { type: "state", state: message.state, ...about } : null;
    case "error":
      return typeof message.code === "number" ? { type: "error", code: message.code, ...about } : null;
    case "credit":
      return typeof message.title === "string" && typeof message.channel === "string"
        ? { type: "credit", title: message.title, channel: message.channel, ...about }
        : null;
    case "progress":
      return typeof message.time === "number" && typeof message.duration === "number" && message.duration > 0
        ? { type: "progress", time: message.time, duration: message.duration, ...about }
        : null;
    default:
      return null;
  }
}

/** The text a web host posts into the frame to give an order. */
export function trailerPlayerCommandMessage(command: TrailerPlayerCommand) {
  return JSON.stringify({ tag: MESSAGE_TAG, command });
}

/** The script a WebView host injects to give an order. */
export function trailerPlayerCommandScript(command: TrailerPlayerCommand) {
  return `window.__trailer&&window.__trailer(${JSON.stringify(command)});true;`;
}

function playerScript(config: TrailerPlayerConfig) {
  // Runs inside the page. Old-style JavaScript on purpose: it must work in
  // whatever web view the device ships, without a build step.
  return `
(function () {
  var config = ${JSON.stringify(config).replace(/</g, "\\u003c")};
  var tag = ${JSON.stringify(MESSAGE_TAG)};
  var player = null, ready = false, failed = false;
  var wantPlaying = !!config.playing, wantMuted = !!config.muted, wantRate = 1;
  var state = -1, ticker = null, captionsOff = false;
  var given = null, credited = null, patience = null;
  var target = null, targetUntil = 0;

  function send(message) {
    message.tag = tag;
    message.video = config.videoKey;
    var text = JSON.stringify(message);
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(text);
    else if (window.parent && window.parent !== window) window.parent.postMessage(text, "*");
  }

  // YouTube shows captions over many trailers unasked, and on a phone they cover
  // a good part of the picture. They stand in for the sound, so they go when it
  // is on. The order only holds once the video plays: given sooner, the captions
  // load after it. "started" repeats it for that moment.
  function captions(started) {
    if (config.captionsWithSound) return;
    try {
      if (!wantMuted && (started || !captionsOff)) { player.unloadModule("captions"); captionsOff = true; }
      else if (wantMuted && captionsOff) { player.loadModule("captions"); captionsOff = false; }
    } catch (error) {}
  }

  function apply() {
    if (!ready || failed) return;
    try {
      if (wantMuted) player.mute(); else player.unMute();
      captions();
      if (player.getPlaybackRate() !== wantRate) player.setPlaybackRate(wantRate);
      if (wantPlaying) { if (state !== 1) player.playVideo(); }
      else if (state === 1 || state === 3) player.pauseVideo();
    } catch (error) {}
  }

  // Hands the player the wanted video. One that should not play yet is only
  // made ready, which is what lets it start at once when its turn comes.
  function show(start) {
    given = config.videoKey;
    failed = false; captionsOff = false; state = -1; target = null;
    try {
      var video = { videoId: config.videoKey, startSeconds: start || 0 };
      if (wantPlaying) player.loadVideoById(video); else player.cueVideoById(video);
    } catch (error) {}
  }

  function load(next) {
    config.videoKey = next.videoKey;
    config.captionsWithSound = !!next.captionsWithSound;
    config.start = next.start || 0;
    wantPlaying = !!next.playing; wantMuted = !!next.muted; wantRate = 1;
    credited = null;
    if (ready) { show(config.start); apply(); }
    // The player itself never arrived. The connection may be back by now.
    else if (failed) { failed = false; boot(); }
    else expectPlayer();
  }

  // YouTube knows the channel a moment later than the title.
  function credit() {
    try {
      var data = player.getVideoData();
      if (!data || !data.title || data.video_id !== config.videoKey) return;
      var text = data.title + "\\n" + (data.author || "");
      if (credited === text) return;
      credited = text;
      send({ type: "credit", title: data.title, channel: data.author || "" });
    } catch (error) {}
  }

  function report() {
    try {
      var duration = player.getDuration(), time = player.getCurrentTime();
      // For a moment after a jump the player still gives the time it came from.
      if (target !== null && Math.abs(time - target) > 1.5 && Date.now() < targetUntil) return;
      target = null;
      if (duration > 0) send({ type: "progress", time: time, duration: duration });
    } catch (error) {}
  }

  window.__trailer = function (command) {
    if (command && command.load) { load(command.load); return; }
    if (command === "play") wantPlaying = true;
    else if (command === "pause") wantPlaying = false;
    else if (command === "mute") wantMuted = true;
    else if (command === "unmute") wantMuted = false;
    else if (/^rate:[0-9.]+$/.test(command)) wantRate = parseFloat(command.slice(5));
    else if (/^seek:[0-9.]+$/.test(command)) {
      if (!ready || failed) return;
      target = parseFloat(command.slice(5)); targetUntil = Date.now() + 1500;
      try { player.seekTo(target, true); } catch (error) {}
      return;
    }
    else return;
    apply();
  };

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (typeof data === "string") { try { data = JSON.parse(data); } catch (error) { return; } }
    if (data && data.tag === tag && data.command) window.__trailer(data.command);
  });

  window.onYouTubeIframeAPIReady = function () {
    given = config.videoKey;
    player = new YT.Player("player", {
      width: "100%",
      height: "100%",
      videoId: config.videoKey,
      host: "https://www.youtube.com",
      playerVars: {
        autoplay: 0, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, playsinline: 1, rel: 0,
        start: Math.floor(config.start || 0),
        mute: wantMuted ? 1 : 0, origin: config.origin, widget_referrer: config.origin
      },
      events: {
        onReady: function () {
          ready = true;
          send({ type: "ready" });
          // Another video was asked for while the player was coming up.
          if (given !== config.videoKey) show(config.start);
          credit();
          apply();
        },
        onStateChange: function (event) {
          state = event.data;
          // A trailer that ends starts over, as the feed never leaves a page by itself.
          if (state === 0) { try { player.seekTo(0, true); if (wantPlaying) player.playVideo(); } catch (error) {} }
          if (state === 1) {
            captions(true);
            try {
              if (player.getPlaybackRate() !== wantRate) player.setPlaybackRate(wantRate);
              if (!wantPlaying) player.pauseVideo();
            } catch (error) {}
            if (!ticker) ticker = setInterval(report, 500);
          } else if (ticker) { clearInterval(ticker); ticker = null; }
          credit();
          send({ type: "state", state: state });
        },
        onAutoplayBlocked: function () { send({ type: "blocked" }); },
        onError: function (event) { failed = true; send({ type: "error", code: Number(event.data) }); }
      }
    });
  };

  function expectPlayer() {
    clearTimeout(patience);
    patience = setTimeout(function () { if (!ready && !failed) send({ type: "error", code: ${PLAYER_ERROR_TIMEOUT} }); }, 15000);
  }

  function boot() {
    var api = document.createElement("script");
    api.src = "https://www.youtube.com/iframe_api";
    api.onerror = function () { failed = true; send({ type: "error", code: ${PLAYER_ERROR_UNREACHABLE} }); };
    document.head.appendChild(api);
    expectPlayer();
  }

  send({ type: "boot" });
  boot();
})();`;
}

export function buildTrailerPlayerDocument(config: TrailerPlayerConfig) {
  if (!isYoutubeKey(config.videoKey)) throw new Error("Not a YouTube video id.");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<meta name="referrer" content="strict-origin-when-cross-origin">
<style>
html, body { margin: 0; width: 100%; height: 100%; overflow: hidden; background: #000; }
#player, iframe { position: absolute; top: 0; left: 0; width: 100%; height: 100%; border: 0; }
</style>
</head>
<body>
<div id="player"></div>
<script>${playerScript(config)}</script>
</body>
</html>`;
}

/**
 * What a player error means for the page: whether another video of the same
 * title is worth trying. A player that never loaded will not load a second
 * video either.
 */
export function isVideoSpecificError(code: number) {
  return code !== PLAYER_ERROR_UNREACHABLE && code !== PLAYER_ERROR_TIMEOUT;
}
