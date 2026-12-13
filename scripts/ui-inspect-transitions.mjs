// Run with UI_INSPECT_TRANSITIONS=true against a test library and populated Discover feeds.
// This function runs in the page so a remount lasting one frame is observable.
export async function checkMediaSwitches(screen) {
  const visible = (selector) => [...document.querySelectorAll(selector)].filter(
    (node) => node.getBoundingClientRect().width > 0
  );
  const option = (name) => visible("[aria-pressed], [role=tab]").find((node) => node.innerText === name);
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const check = (ok, message) => {
    if (!ok) throw new Error(screen + " — " + message);
  };
  const ready = performance.now() + 15000;
  const hero = () => visible('[aria-label^="View details for "]')[0];
  while (!option("All") || (screen === "discover" && !hero())) {
    check(performance.now() < ready, "Missing categories or featured title");
    await frame();
  }
  await document.fonts.ready;
  await frame();
  const initialY = option("All").getBoundingClientRect().top;
  let frames = 0;
  let selected = 0;
  async function tap(name, target) {
    const button = option(name);
    check(button, "Missing " + name);
    button.click();
    const start = performance.now();
    let current;
    let settled = 0;
    const state = button.getAttribute("role") === "tab" ? "aria-selected" : "aria-pressed";
    do {
      await frame();
      const all = option("All");
      check(all, "Lost the category selector");
      const slot = all.getBoundingClientRect();
      const thumb = all.parentElement.firstElementChild;
      check(!thumb.hasAttribute("aria-pressed"), "Lost selection during " + name);
      current = (thumb.getBoundingClientRect().left - slot.left) / slot.width;
      check(Math.abs(slot.top - initialY) < 2 && slot.top >= 0, "Categories jumped on " + name);
      check(current >= Math.min(selected, target) - 0.03 && current <= Math.max(selected, target) + 0.03,
        "Indicator left the path from " + selected + " to " + target + " at " + current);
      if (screen === "discover") check(hero(), "Featured title disappeared on " + name);
      frames++;
      const reached = Math.abs(current - target) < 0.03 && option(name)?.getAttribute(state) === "true";
      settled = reached ? settled + 1 : 0;
      check(performance.now() - start < 5000, "Did not settle on " + name);
    } while (settled < 3 || performance.now() - start < 350);
    selected = target;
  }
  if (screen === "home") {
    for (const [name, index] of [["TV Shows", 1], ["Anime", 2]]) {
      await tap(name, index);
      await tap("Schedule", index);
      await tap("Watchlist", index);
    }
    // The final TV tap must survive even when several arrive before paint.
    await tap("TV Shows", 1);
    for (let i = 0; i < 3; i++) {
      option("Anime").click();
      option("TV Shows").click();
    }
    const deadline = performance.now() + 3000;
    let stable = 0;
    while (stable < 5) {
      await frame();
      const all = option("All");
      const slot = all.getBoundingClientRect();
      const thumb = all.parentElement.firstElementChild.getBoundingClientRect();
      const atTV = Math.abs(thumb.left - slot.left - slot.width) < 2;
      const selectedTV = option("TV Shows").getAttribute("aria-pressed") === "true";
      stable = atTV && selectedTV ? stable + 1 : 0;
      frames++;
      check(performance.now() < deadline, "Rapid taps lost the final TV Shows selection");
    }
  } else {
    await tap("Movies", 3);
    await tap("Anime", 2);
    await tap("TV Shows", 1);
  }
  await tap("All", 0);
  return { screen, frames };
}

export async function inspectTransitions(browser, { baseUrl, navigateWithAuthRecovery }) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    const page = await context.newPage();
    for (const screen of ["home", "discover", "library"]) {
      await navigateWithAuthRecovery(page, "transitions", baseUrl + "/" + screen, 600, screen);
      const result = await page.evaluate(checkMediaSwitches, screen);
      console.log("[ui-inspect]", screen, result.frames, "transition frames checked");
    }
    const search = page.getByPlaceholder("Search by title or year");
    await search.fill("unmatched-title-81ea9a");
    await page.getByText("No matching titles").waitFor();
    await page.getByRole("button", { name: "Clear search and filters" }).click();
    await page.getByText("No matching titles").waitFor({ state: "hidden" });
    const bounds = await search.boundingBox();
    if (!bounds || bounds.y < 0 || bounds.y + bounds.height > 844) {
      throw new Error("Library search scrolled out of reach on empty results");
    }
  } finally {
    await context.close();
  }
}
