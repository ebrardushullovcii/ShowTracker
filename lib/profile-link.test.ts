import assert from "node:assert/strict";
import test from "node:test";
import { profileLinkForIphone } from "@/lib/profile-link";
import { youtubeSearchUrl } from "@/lib/trailers/pick";

test("a link to the Profile tab opens the Profile page on iPhone, in every form a link can arrive in", () => {
  assert.equal(profileLinkForIphone("/profile"), "/account");
  assert.equal(profileLinkForIphone("profile"), "account");
  assert.equal(profileLinkForIphone("/profile/"), "/account");
  assert.equal(profileLinkForIphone("/profile?tab=lists"), "/account?tab=lists");
  assert.equal(profileLinkForIphone("showtracker://profile"), "showtracker://account");
  assert.equal(profileLinkForIphone("showtracker:///profile"), "showtracker:///account");
  assert.equal(
    profileLinkForIphone("https://showtrackerapp.netlify.app/profile#stats"),
    "https://showtrackerapp.netlify.app/account#stats"
  );
});

test("every other link is left exactly as it arrived", () => {
  for (const path of [
    "/profile/settings",
    "showtracker:///profile/settings",
    "/profiles",
    "/home",
    "/show/tmdb:tv:100088",
    "showtracker:///home",
    "/list/profile",
    "https://showtrackerapp.netlify.app/share/abc?next=/profile",
    "",
  ]) {
    assert.equal(profileLinkForIphone(path), path);
  }
});

test("a trailer that is gone from YouTube is looked up by title instead", () => {
  assert.equal(
    youtubeSearchUrl("Dune: Part Two"),
    "https://www.youtube.com/results?search_query=Dune%3A%20Part%20Two%20trailer"
  );
});
