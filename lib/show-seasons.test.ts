import assert from "node:assert/strict";
import test from "node:test";
import type { NormalizedSeason } from "./api/types";
import { isSeasonCompletedWithBackfill } from "./show-detail-helpers";
import { SeasonUnavailableError, findPreviousUnwatchedEpisodes, loadSeasonKeysTogether, shareInFlight } from "./show-seasons";

const keysFor = (season: number) => season % 3 ? [`${season}:1`, `${season}:1`, `${season}:4`] : [];
const answer = (seasons: number[]) => seasons.map(season => ({ season, keys: keysFor(season) }));

test("75 seasons split at 50 without losing zero, duplicates or empty responses", async () => {
  const seasons = Array.from({ length: 75 }, (_, i) => i);
  const batches: number[][] = [];
  const loaded = await loadSeasonKeysTogether({
    seasons: [...seasons, 0, 51],
    askTogether: async batch => { batches.push(batch); return answer(batch); },
    askOne: async () => assert.fail("unexpected fallback"),
  });
  assert.deepEqual(batches, [seasons.slice(0, 50), seasons.slice(50)]);
  assert.deepEqual(loaded, new Map(seasons.map(n => [n, new Set(keysFor(n))])));
  assert.deepEqual(await loadSeasonKeysTogether({
    seasons: [], askTogether: async () => assert.fail(), askOne: async () => assert.fail(),
  }), new Map());
});

test("older servers and partial answers fall back only for unresolved seasons", async () => {
  const seasons = Array.from({ length: 55 }, (_, i) => i);
  for (const fail of ["all", "second", "partial"]) {
    const fallback: number[] = [];
    const loaded = await loadSeasonKeysTogether({
      seasons,
      askTogether: async batch => {
        if (fail === "all" || (fail === "second" && batch[0] === 50)) throw new Error("Unknown query");
        return answer(batch.filter(n => fail !== "partial" || n !== 3));
      },
      askOne: async season => { fallback.push(season); return keysFor(season); },
    });
    assert.deepEqual(fallback, fail === "all" ? seasons : fail === "second" ? seasons.slice(50) : [3]);
    assert.deepEqual(loaded, new Map(seasons.map(n => [n, new Set(keysFor(n))])));
  }
  await assert.rejects(loadSeasonKeysTogether({
    seasons: [4], askTogether: async () => { throw new Error("Unavailable"); },
    askOne: async () => { throw new Error("Offline"); },
  }), /Offline/);
});

const episode = (seasonNumber: number, episodeNumber: number) =>
  ({ id: `${seasonNumber}:${episodeNumber}`, seasonNumber, episodeNumber });
const episodes = (season: number) => [1, 2, 3, 4].map(n => episode(season, n));

test("catch-up uses restored keys over stale server results and applies pending watches and unwatches last", async () => {
  const current = { 0: new Set(["0:1", "0:2", "0:3"]), 1: new Set(["1:2"]) };
  const overrides = { "0:1": false, "0:3": true, "1:1": true, "1:3": true, "2:1": false, "2:2": true };
  const calls: number[] = [];
  const { prior, watchedKeys, targetAlreadyWatched } = await findPreviousUnwatchedEpisodes({
    seasons: [{ seasonNumber: 0, episodeCount: 3 }, { seasonNumber: 1, episodeCount: 3 },
      { seasonNumber: 2, episodes: episodes(2) }],
    target: episode(2, 3),
    loaded: new Map([[0, new Set<string>()], [1, new Set(["1:1"])], [2, new Set(["2:1"])]]),
    currentKeys: () => current,
    pendingOverrides: () => overrides,
    resolveSeasonEpisodes: async season => { calls.push(season.seasonNumber); return episodes(season.seasonNumber); },
    isReleased: e => e.episodeNumber < 4,
  });
  assert.deepEqual(calls, [0]);
  assert.deepEqual(prior.map(e => e.id), ["0:1", "2:1"]);
  assert.equal(targetAlreadyWatched, false);
  assert.equal(watchedKeys.has("2:2"), true);
  assert.equal(watchedKeys.has("2:1"), false);
});

test("an Undo and re-watch during a sequential provider lookup revise even previously skipped seasons", async () => {
  let current: Record<number, Set<string>> = {};
  let overrides: Record<string, boolean> = { "1:1": false };
  const calls: number[] = [];
  let inFlight = 0;
  const { prior } = await findPreviousUnwatchedEpisodes({
    seasons: [0, 1, 2, 3].map(seasonNumber => ({ seasonNumber, episodeCount: 3 })),
    target: episode(3, 2),
    loaded: new Map([[0, new Set(["0:1", "0:2", "0:3"])], [1, new Set(["1:1"])]]),
    currentKeys: () => current,
    pendingOverrides: () => overrides,
    resolveSeasonEpisodes: async ({ seasonNumber }) => {
      assert.equal(++inFlight, 1);
      calls.push(seasonNumber);
      await Promise.resolve();
      if (seasonNumber === 2) {
        current = { 1: new Set(["1:2", "1:3"]), 2: new Set(["2:1"]) };
        overrides = { "0:2": false, "1:1": true, "2:2": true, "3:1": true };
      }
      inFlight--;
      return episodes(seasonNumber);
    },
    isReleased: e => e.episodeNumber < 4,
  });
  assert.deepEqual(calls, [1, 2, 3, 0]);
  assert.deepEqual(prior.map(e => e.id), ["0:2", "2:3"]);
});

test("catch-up completion uses the same final watched snapshot when watches or unwatches land mid-lookup", async () => {
  const s2Released = [episode(2, 1), episode(2, 2), episode(2, 3)];

  // False-negative case: S2E1 becomes watched during S1 lookup while tapping S2E3.
  {
    let overrides: Record<string, boolean> = {};
    const result = await findPreviousUnwatchedEpisodes({
      seasons: [{ seasonNumber: 1, episodeCount: 3 }, { seasonNumber: 2, episodes: s2Released }],
      target: episode(2, 3),
      loaded: new Map([[1, new Set(["1:1", "1:2"])], [2, new Set<string>()]]),
      currentKeys: () => ({}),
      pendingOverrides: () => overrides,
      resolveSeasonEpisodes: async (season) => {
        await Promise.resolve();
        if (season.seasonNumber === 1) overrides = { "2:1": true };
        return episodes(season.seasonNumber);
      },
      isReleased: (e) => e.episodeNumber <= 3,
    });
    assert.deepEqual(result.prior.map((e) => e.id), ["1:3", "2:2"]);
    assert.equal(
      isSeasonCompletedWithBackfill(s2Released, "2:3", result.watchedKeys, result.prior),
      true
    );
  }

  // False-positive case: S2E3 becomes unwatched during S1 lookup while tapping S2E2.
  {
    let overrides: Record<string, boolean> = {};
    const result = await findPreviousUnwatchedEpisodes({
      seasons: [{ seasonNumber: 1, episodeCount: 3 }, { seasonNumber: 2, episodes: s2Released }],
      target: episode(2, 2),
      loaded: new Map([[1, new Set(["1:1", "1:2"])], [2, new Set(["2:3"])]]),
      currentKeys: () => ({}),
      pendingOverrides: () => overrides,
      resolveSeasonEpisodes: async (season) => {
        await Promise.resolve();
        if (season.seasonNumber === 1) overrides = { "2:3": false };
        return episodes(season.seasonNumber);
      },
      isReleased: (e) => e.episodeNumber <= 3,
    });
    assert.deepEqual(result.prior.map((e) => e.id), ["1:3", "2:1"]);
    assert.equal(
      isSeasonCompletedWithBackfill(s2Released, "2:2", result.watchedKeys, result.prior),
      false
    );
  }

  // Target revalidation: target itself becomes watched during lookup.
  {
    let overrides: Record<string, boolean> = {};
    const result = await findPreviousUnwatchedEpisodes({
      seasons: [{ seasonNumber: 1, episodeCount: 3 }, { seasonNumber: 2, episodes: s2Released }],
      target: episode(2, 2),
      loaded: new Map([[1, new Set(["1:1", "1:2"])], [2, new Set<string>()]]),
      currentKeys: () => ({}),
      pendingOverrides: () => overrides,
      resolveSeasonEpisodes: async (season) => {
        await Promise.resolve();
        if (season.seasonNumber === 1) overrides = { "2:2": true };
        return episodes(season.seasonNumber);
      },
      isReleased: (e) => e.episodeNumber <= 3,
    });
    assert.equal(result.targetAlreadyWatched, true);
  }
});

test("catch-up agrees with per-season watched sets for every watch and override combination", async () => {
  const seasons: NormalizedSeason[] = [{ seasonNumber: 1, episodeCount: 3 }, { seasonNumber: 2 }];
  const earlier = [...episodes(1).slice(0, 3), episode(2, 1)];
  for (let mask = 0; mask < 16; mask++) {
    const watched = earlier.filter((_, i) => mask & (1 << i));
    const loaded = new Map(seasons.map(({ seasonNumber }) =>
      [seasonNumber, new Set(watched.filter(e => e.seasonNumber === seasonNumber).map(e => e.id))]));
    for (let changes = 0; changes < 81; changes++) {
      const overrides: Record<string, boolean> = {};
      earlier.forEach((e, i) => {
        const value = Math.floor(changes / 3 ** i) % 3;
        if (value) overrides[e.id] = value === 2;
      });
      const current = {};
      const { prior } = await findPreviousUnwatchedEpisodes({
        seasons, loaded, target: episode(2, 2),
        currentKeys: () => current, pendingOverrides: () => overrides,
        resolveSeasonEpisodes: async season => episodes(season.seasonNumber),
        isReleased: e => e.episodeNumber < 4,
      });
      assert.deepEqual(prior, earlier.filter(e => !(overrides[e.id] ?? watched.includes(e))));
    }
  }
});

test("catch-up waits for a season that is already being loaded ahead", async () => {
  const running = new Map<string, Promise<ReturnType<typeof episodes> | null>>();
  let requests = 0;
  let arrive = () => {};
  const resolve = (season: NormalizedSeason) => shareInFlight(running, `${season.seasonNumber}`, async () => {
    requests += 1;
    await new Promise<void>((done) => { arrive = done; });
    return episodes(season.seasonNumber);
  });
  const ahead = resolve({ seasonNumber: 1 });
  const checking = findPreviousUnwatchedEpisodes({
    seasons: [{ seasonNumber: 1, episodeCount: 4 }, { seasonNumber: 2, episodes: episodes(2) }],
    target: episode(2, 1), loaded: new Map(), currentKeys: () => ({}), pendingOverrides: () => ({}),
    resolveSeasonEpisodes: resolve, isReleased: () => true,
  });
  arrive();
  assert.deepEqual((await checking).prior.map(e => e.id), ["1:1", "1:2", "1:3", "1:4"]);
  assert.equal((await ahead)?.length, 4);
  assert.equal(requests, 1);
  assert.equal(running.size, 0);
});

test("a season that could not be loaded is not one without missing episodes", async () => {
  await assert.rejects(findPreviousUnwatchedEpisodes({
    seasons: [{ seasonNumber: 1, episodeCount: 4 }, { seasonNumber: 2, episodes: episodes(2) }],
    target: episode(2, 1), loaded: new Map(), currentKeys: () => ({}), pendingOverrides: () => ({}),
    resolveSeasonEpisodes: async () => null, isReleased: () => true,
  }), SeasonUnavailableError);
});

test("a failed load is shared too, and can be tried again", async () => {
  const running = new Map<string, Promise<number>>();
  let broken = true;
  const load = () => shareInFlight(running, "1", async () => { if (broken) throw new Error("Offline"); return 1; });
  const [a, b] = await Promise.allSettled([load(), load()]);
  assert.deepEqual([a.status, b.status], ["rejected", "rejected"]);
  broken = false;
  assert.equal(await load(), 1);
});
