import assert from "node:assert/strict";
import test from "node:test";
import { browserAllowsSound } from "@/lib/trailers/sound";

test("only what the browser counts as an interaction unlocks sound", () => {
  const untouched = { userActivation: { hasBeenActive: false } };
  assert.equal(browserAllowsSound(untouched), false);
  // Ctrl for a zoom or Win+Shift for a screenshot: the page hears a key, the browser does not count it.
  assert.equal(browserAllowsSound(untouched, "keydown"), false);
  assert.equal(browserAllowsSound(untouched, "pointerup"), false);
  assert.equal(browserAllowsSound({ userActivation: { hasBeenActive: true } }), true);
});

test("a browser that cannot be asked is trusted after a click, and never before one", () => {
  assert.equal(browserAllowsSound({}), false);
  assert.equal(browserAllowsSound({}, "keydown"), false);
  assert.equal(browserAllowsSound({}, "pointerup"), true);
  assert.equal(browserAllowsSound(undefined, "pointerup"), false);
});
