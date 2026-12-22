import { MESSAGE_TAG } from "./player-document";

/** This much video lying ready for this long, asked to play and without a picture. */
const READY_SECONDS = 2;
const BROKEN_AFTER_MS = 800;

/**
 * Notices a player that has come up broken.
 *
 * On an iPhone YouTube's player now and then downloads a video and never shows its
 * first picture. Pausing, seeking and even another video change nothing: everything
 * given to it hangs, until the player is built again. YouTube reports it as loading
 * and tells the page outside that nothing has arrived, so this looks at the video
 * itself. On a slow connection little lies ready, which is how the two are told apart.
 *
 * Runs in every frame of the web view and acts only in YouTube's own.
 */
export const brokenPlayerScript = `
(function () {
  if (!/(^|\\.)youtube(-nocookie)?\\.com$/.test(location.hostname)) return;
  var since = 0;
  function ready(video) {
    if (!video || video.paused || video.readyState > 1) return 0;
    for (var i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= video.currentTime + 0.5 && video.buffered.end(i) > video.currentTime) return video.buffered.end(i) - video.currentTime;
    }
    return 0;
  }
  setInterval(function () {
    try {
      if (ready(document.querySelector("video")) < ${READY_SECONDS}) { since = 0; return; }
      if (!since) { since = Date.now(); return; }
      if (Date.now() - since < ${BROKEN_AFTER_MS}) return;
      since = 0;
      window.webkit.messageHandlers.ReactNativeWebView.postMessage(JSON.stringify({
        tag: ${JSON.stringify(MESSAGE_TAG)}, type: "stalled", video: document.getElementById("movie_player").getVideoData().video_id
      }));
    } catch (error) {}
  }, 200);
})();
true;`;
