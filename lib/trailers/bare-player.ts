/**
 * Takes YouTube's title, buttons and logo off the picture.
 *
 * YouTube lays them over the video for about four seconds each time it starts,
 * resumes or skips, and has no setting for it. In the iPhone app they are hidden
 * and what they offer is on the page instead: the video's title and channel under
 * the synopsis, and a button that opens the same video on YouTube.
 *
 * Hiding them goes against YouTube's rules for its player. This is the one switch:
 * `false` gives the buttons back, and the page goes back to covering the pauses.
 */
export const HIDE_PLAYER_BUTTONS = true;

/**
 * Named one by one, never the player around them: the picture, its captions and
 * any message from YouTube stay, and a part YouTube renames simply shows again.
 */
const PARTS = [
  // The player phones get.
  "cued-overlay",
  ".player-controls-background-container",
  "player-top-controls",
  "player-middle-controls",
  "player-bottom-controls",
  "player-fullscreen-controls",
  "player-user-edu-tooltip",
  // The older one.
  ".ytp-chrome-top",
  ".ytp-chrome-bottom",
  ".ytp-gradient-top",
  ".ytp-gradient-bottom",
  ".ytp-watermark",
  ".ytp-pause-overlay",
  ".ytp-large-play-button",
  ".ytp-ce-element",
];

/**
 * Runs in every frame of the web view and acts only in YouTube's own. While an ad
 * plays nothing is hidden: its label and its skip button belong to the viewer.
 */
export const barePlayerScript = `
(function () {
  if (!/(^|\\.)youtube(-nocookie)?\\.com$/.test(location.hostname)) return;
  var root = document.documentElement, style = document.createElement("style");
  style.textContent = ${JSON.stringify(PARTS.map((part) => `html[data-bare] ${part}`).join(","))} + "{display:none!important}";
  function check() {
    try {
      if (!style.parentNode && document.head) document.head.appendChild(style);
      var player = document.getElementById("movie_player");
      var ad = !!player && typeof player.getAdState === "function" && player.getAdState() > 0;
      if (ad === root.hasAttribute("data-bare")) root.toggleAttribute("data-bare", !ad);
    } catch (error) { root.removeAttribute("data-bare"); }
  }
  check();
  document.addEventListener("DOMContentLoaded", check);
  setInterval(check, 300);
})();
true;`;
