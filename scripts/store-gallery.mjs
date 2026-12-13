// Typeset the App Store gallery around full, unmodified portrait iPhone captures.
// node scripts/store-gallery.mjs <captures> <output> home episodes schedule discover together profile library
import { chromium } from "@playwright/test";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRequire } from "node:module";

const [source, output] = process.argv.slice(2);
if (!source || !output || source === output) throw new Error("Specify separate capture and output directories.");

const features = [
  ["search", "Search titles", "and people.", "ffc374", "bb5621"],
  ["for-you", "Picks based on", "your history.", "7fe6c0", "107b71"],
  ["home", "Pick up where", "you left off.", "ff837b", "c82b3a"],
  ["episodes", "Check off", "each episode.", "7fe6c0", "107b71"],
  ["schedule", "See what’s", "airing next.", "ffc374", "bb5621"],
  ["discover", "Find your next", "favorite show.", "ff9890", "d52853"],
  ["together", "Keep track", "together.", "c3acff", "6945c1"],
  ["profile", "See your", "watch stats.", "ffc376", "c95a22"],
  ["library", "TV, anime", "and movies.", "ff887f", "d53039"],
];
const chosen = process.argv.slice(4);
if (chosen.length < 1 || chosen.length > 10 || new Set(chosen).size !== chosen.length) {
  throw new Error("List the names of 1 to 10 distinct screens in display order after the directories.");
}
const slides = chosen.map(key => {
  const feature = features.find(([name]) => name === key);
  if (!feature) throw new Error("Unknown screen " + key);
  return feature;
});
const require = createRequire(import.meta.url);
const font = await readFile(require.resolve("@expo-google-fonts/manrope/800ExtraBold/Manrope_800ExtraBold.ttf"), "base64");
const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
try {
  await mkdir(output, { recursive: true });
  const page = await browser.newPage({ viewport: { width: 1320, height: 2868 } });
  for (const [index, [name, first, second, ink, glow]] of slides.entries()) {
    const data = await readFile(join(source, name + ".png"), "base64");
    await page.setContent(`<!doctype html><meta charset="utf-8">
      <style>
        @font-face { font-family: Manrope; src: url(data:font/ttf;base64,${font}); font-weight:800 }
        * { box-sizing:border-box }
        body { margin:0; overflow:hidden; height:100vh; color:#fffaf6;
          background: radial-gradient(ellipse 87% 40% at 35% 36%, #${glow}d4, transparent),
          radial-gradient(ellipse 62% 27% at 95% 90%, #${glow}78, transparent),
          linear-gradient(154deg, #${glow}4a, transparent 42%), #0c090e }
        .stripe { position:absolute; width:1720px; height:470px; border-radius:250px;
          border:2px solid #${ink}30; transform:rotate(-33deg);
          background:linear-gradient(100deg, #${ink}18, #${glow}26 30%, #${glow}7a);
          box-shadow:inset 0 10px 100px #${ink}0a }
        .one { left:-910px; top:908px }
        .two { left:420px; top:1390px }
        .three { left:-740px; top:2100px }
        h1 { margin:0; position:absolute; inset:0 0 auto; height:495px;
          font:800 150px/1.03 Manrope; letter-spacing:-8px;
          display:flex; flex-direction:column; align-items:center; justify-content:center }
        span { display:block; white-space:nowrap; padding-right:8px }
        span:last-child { color:#${ink} }
        .frame { position:absolute; left:50%; transform:translateX(-50%); top:510px;
          background:linear-gradient(135deg, #303038, #dddbe1 7%, #45444b 14%, #1d1b22 29%, #939198 58%, #333239 76%, #bbbbc1 91%, #34323a);
          padding:7px; border-radius:186px;
          box-shadow:0 42px 110px 10px #0009,0 10px 24px #0006,inset 0 1px 3px #fffd }
        .bezel { padding:22px; border-radius:179px; background:#050507; box-shadow:inset 0 0 0 2px #141418 }
        img { display:block; width:1018px; height:auto; border-radius:157px }
      </style>
      <div class="stripe one"></div><div class="stripe two"></div><div class="stripe three"></div>
      <h1><span>${first}</span><span>${second}</span></h1>
      <div class="frame"><div class="bezel"><img src="data:image/png;base64,${data}" alt=""></div></div>`);
    await page.evaluate(async () => {
      await document.fonts.ready;
      const image = document.querySelector("img");
      await image.decode();
      if (image.naturalWidth < 1018 || Math.abs(image.naturalHeight / image.naturalWidth - 2.174) > 0.03)
        throw new Error("Use a full-resolution iPhone capture");
      const heading = document.querySelector("h1");
      const spans = [...heading.children];
      let size = 150;
      while (spans.some(el => el.offsetWidth > 1150) && size > 112) {
        heading.style.fontSize = --size + "px";
      }
      if (spans.some(el => el.offsetWidth > 1150) || document.querySelector(".frame").getBoundingClientRect().bottom > 2810)
        throw new Error("Content outside the intended margins");
    });
    const path = join(output, String(index + 1).padStart(2, "0") + "-" + name + ".png");
    await page.screenshot({ path });
    console.log(path);
  }
} finally {
  await browser.close();
}
