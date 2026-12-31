import assert from "node:assert/strict";
import test from "node:test";
import {
  ALLOWED_RELATIONS,
  DEFAULT_CURATED_PATH,
  SYNC_CHUNK_SIZE,
  SYNC_MAX_PAYLOAD_BYTES,
  assembleFranchiseRows,
  buildFranchiseItem,
  chunkArray,
  chunkSyncRows,
  evaluateTmdbCandidate,
  getInverseRelation,
  inferFranchiseSiblingRelation,
  loadCuratedConfig,
  mapWikidataDirectRelation,
  parseCliArgs,
  resolveShouldPrune,
  syncRowsToConvex,
} from "./franchise-relations.mjs";

function makeTmdbTv(id, name, overrides = {}) {
  return {
    id,
    name,
    adult: false,
    poster_path: `/poster-${id}.jpg`,
    backdrop_path: `/backdrop-${id}.jpg`,
    first_air_date: "2020-01-01",
    overview: `Overview for ${name}`,
    genres: [{ id: 18, name: "Drama" }],
    vote_average: 8.14,
    vote_count: 500,
    original_language: "en",
    origin_country: ["US"],
    type: "Scripted",
    status: "Ended",
    ...overrides,
  };
}

function makeTmdbMovie(id, title, overrides = {}) {
  return {
    id,
    title,
    adult: false,
    poster_path: `/poster-${id}.jpg`,
    backdrop_path: `/backdrop-${id}.jpg`,
    release_date: "2024-05-01",
    overview: `Overview for ${title}`,
    genres: [{ id: 28, name: "Action" }],
    vote_average: 7.66,
    vote_count: 850,
    original_language: "en",
    production_countries: [{ iso_3166_1: "US", name: "United States" }],
    runtime: 115,
    status: "Released",
    ...overrides,
  };
}

test("curated.json loads cleanly with valid keys, relations, and zero self-links", () => {
  const { edges, denylistKeys, denylistPairs } = loadCuratedConfig(DEFAULT_CURATED_PATH);
  assert.ok(edges.length >= 100, `expected rich curated seed, got ${edges.length}`);
  assert.ok(denylistKeys instanceof Set);
  assert.ok(denylistPairs instanceof Set);

  const seenDirected = new Set();
  for (const edge of edges) {
    assert.notEqual(edge.fromKey, edge.toKey, `self-link in curated.json: ${edge.fromKey}`);
    assert.ok(ALLOWED_RELATIONS.has(edge.relation), `invalid relation: ${edge.relation}`);
    assert.ok(ALLOWED_RELATIONS.has(edge.inverseRelation), `invalid inverse: ${edge.inverseRelation}`);
    const pairKey = `${edge.fromKey}->${edge.toKey}`;
    assert.ok(!seenDirected.has(pairKey), `duplicate curated edge: ${pairKey}`);
    seenDirected.add(pairKey);
  }
});

test("getInverseRelation maps all 10 allowed relations cleanly", () => {
  assert.equal(getInverseRelation("spinoff", "tv", "tv"), "original");
  assert.equal(getInverseRelation("revival", "tv", "tv"), "original");
  assert.equal(getInverseRelation("more_seasons", "tv", "tv"), "original");
  assert.equal(getInverseRelation("remake", "tv", "tv"), "original");
  assert.equal(getInverseRelation("continuation_movie", "tv", "movie"), "original");
  assert.equal(getInverseRelation("special_movie", "tv", "movie"), "original");
  assert.equal(getInverseRelation("sequel", "tv", "tv"), "prequel");
  assert.equal(getInverseRelation("prequel", "tv", "tv"), "sequel");
  assert.equal(getInverseRelation("related_movie", "tv", "movie"), "original");
  assert.equal(getInverseRelation("related_movie", "movie", "movie"), "related_movie");
  assert.equal(getInverseRelation("original", "tv", "movie"), "related_movie");
  assert.equal(getInverseRelation("original", "tv", "tv"), "spinoff");
});

test("buildFranchiseItem emits Convex-safe schema and omits missing optional fields", () => {
  const full = buildFranchiseItem(
    "tv",
    makeTmdbTv(280110, "My Hero Academia: Vigilantes", {
      first_air_date: "2025-04-07",
      genres: [
        { id: 16, name: "Animation" },
        { id: 10759, name: "Action & Adventure" },
      ],
      vote_average: 8.24,
      vote_count: 101,
      original_language: "ja",
      origin_country: ["JP"],
    }),
    "spinoff"
  );
  assert.deepEqual(full, {
    mediaType: "tv",
    tmdbId: 280110,
    title: "My Hero Academia: Vigilantes",
    relation: "spinoff",
    posterUrl: "https://image.tmdb.org/t/p/w500/poster-280110.jpg",
    backdropUrl: "https://image.tmdb.org/t/p/w780/backdrop-280110.jpg",
    firstAired: "2025-04-07",
    overview: "Overview for My Hero Academia: Vigilantes",
    genres: ["Animation", "Action & Adventure"],
    genreIds: [16, 10759],
    rating: 8.2,
    voteCount: 101,
    originalLanguage: "ja",
    originCountry: ["JP"],
  });

  const sparse = buildFranchiseItem(
    "movie",
    {
      id: 999,
      title: "Sparse Movie",
      poster_path: "/sparse.jpg",
      backdrop_path: null,
      release_date: "",
      overview: "   ",
      genres: [],
      vote_average: 0,
      vote_count: 0,
      original_language: "",
      production_countries: [],
    },
    "related_movie"
  );
  assert.deepEqual(sparse, {
    mediaType: "movie",
    tmdbId: 999,
    title: "Sparse Movie",
    relation: "related_movie",
    posterUrl: "https://image.tmdb.org/t/p/w500/sparse.jpg",
  });
  for (const value of Object.values(sparse)) {
    assert.notEqual(value, null);
    assert.notEqual(value, undefined);
  }
});

test("evaluateTmdbCandidate filters adult, missing poster/title, stage plays, talk/news, making-of documentaries, shorts, and old 0-vote knockoffs", () => {
  assert.equal(evaluateTmdbCandidate(makeTmdbMovie(1, "Adult Film", { adult: true }), { mediaType: "movie" }).reason, "adult_flag");
  assert.equal(evaluateTmdbCandidate(makeTmdbMovie(2, "Game of Bones: Winter is Cumming"), { mediaType: "movie" }).reason, "adult_title");
  assert.equal(evaluateTmdbCandidate(makeTmdbMovie(3, "No Poster", { poster_path: null }), { mediaType: "movie" }).reason, "missing_poster");
  assert.equal(evaluateTmdbCandidate(makeTmdbTv(4, "   "), { mediaType: "tv" }).reason, "missing_title");
  assert.equal(evaluateTmdbCandidate(makeTmdbMovie(5, "Chainsaw Man: The Stage - Reze Arc"), { mediaType: "movie" }).reason, "noise_title");
  assert.equal(evaluateTmdbCandidate(makeTmdbMovie(6, "Demon Slayer Live in Concert"), { mediaType: "movie" }).reason, "noise_title");
  assert.equal(evaluateTmdbCandidate(makeTmdbTv(7, "Official Podcast"), { mediaType: "tv" }).reason, "noise_title");
  assert.equal(
    evaluateTmdbCandidate(makeTmdbTv(8, "Talking Bad", { genres: [{ id: 10767, name: "Talk" }] }), { mediaType: "tv" }).reason,
    "talk_or_news_genre"
  );
  assert.equal(
    evaluateTmdbCandidate(makeTmdbTv(9, "After Show", { type: "Talk Show" }), { mediaType: "tv" }).reason,
    "talk_or_news_type"
  );
  assert.equal(
    evaluateTmdbCandidate(makeTmdbMovie(10, "Game of Thrones: The Last Watch", { genres: [{ id: 99, name: "Documentary" }] }), {
      mediaType: "movie",
      sourceIsDocumentary: false,
    }).reason,
    "documentary_noise"
  );
  assert.equal(
    evaluateTmdbCandidate(makeTmdbMovie(10, "Companion Doc", { genres: [{ id: 99, name: "Documentary" }] }), {
      mediaType: "movie",
      sourceIsDocumentary: true,
    }).ok,
    true
  );
  // Documentary source linking to non-documentary franchise movie is dropped symmetrically
  assert.equal(
    evaluateTmdbCandidate(makeTmdbMovie(101, "No Time to Die", { genres: [{ id: 28, name: "Action" }] }), {
      mediaType: "movie",
      sourceIsDocumentary: true,
    }).reason,
    "documentary_noise"
  );
  // Stage musical, placeholder title, LEGO tie-in on non-LEGO show, and low-vote foreign remake
  assert.equal(evaluateTmdbCandidate(makeTmdbMovie(102, "Shrek the Musical"), { mediaType: "movie" }).reason, "noise_title");
  assert.equal(evaluateTmdbCandidate(makeTmdbMovie(103, "Untitled James Bond Film"), { mediaType: "movie" }).reason, "noise_title");
  assert.equal(
    evaluateTmdbCandidate(makeTmdbTv(104, "LEGO ONE PIECE"), { mediaType: "tv", sourceTitle: "One Piece" }).reason,
    "lego_tiein_noise"
  );
  assert.equal(
    evaluateTmdbCandidate(makeTmdbTv(105, "Pesadelo na Cozinha", { original_language: "pt", vote_count: 15 }), {
      mediaType: "tv",
      sourceOriginalLanguage: "en",
    }).reason,
    "low_signal_foreign_adaptation"
  );
  // High-signal foreign adaptation passes (>= 100 votes)
  assert.equal(
    evaluateTmdbCandidate(makeTmdbTv(106, "Money Heist: Korea", { original_language: "ko", vote_count: 740 }), {
      mediaType: "tv",
      sourceOriginalLanguage: "es",
    }).ok,
    true
  );
  assert.equal(
    evaluateTmdbCandidate(makeTmdbMovie(11, "Naruto x UT", { runtime: 6 }), { mediaType: "movie" }).reason,
    "short_movie_runtime"
  );
  assert.equal(
    evaluateTmdbCandidate(makeTmdbMovie(12, "Obscure Knockoff", { release_date: "2014-01-01", vote_count: 1 }), { mediaType: "movie" }).reason,
    "low_signal_old"
  );
  // Upcoming 2026/2027 title with 0 votes is preserved
  assert.equal(
    evaluateTmdbCandidate(makeTmdbTv(13, "Vought Rising", { first_air_date: "2027-03-03", vote_count: 0, status: "In Production" }), {
      mediaType: "tv",
    }).ok,
    true
  );
  // Curated links bypass heuristic filters (like short runtime), but STILL enforce adult + poster
  assert.equal(
    evaluateTmdbCandidate(makeTmdbMovie(14, "Special OVA", { runtime: 25 }), { mediaType: "movie", isCurated: true }).ok,
    true
  );
  assert.equal(
    evaluateTmdbCandidate(makeTmdbMovie(15, "Adult Curated", { adult: true }), { mediaType: "movie", isCurated: true }).ok,
    false
  );
});

test("assembleFranchiseRows merges curated over Wikidata, deduplicates, builds inverse links, and drops self-links", () => {
  const tmdbMap = new Map([
    ["tv:65930", makeTmdbTv(65930, "My Hero Academia", { first_air_date: "2016-04-03" })],
    ["tv:280110", makeTmdbTv(280110, "My Hero Academia: Vigilantes", { first_air_date: "2025-04-07" })],
    ["movie:592350", makeTmdbMovie(592350, "My Hero Academia: Heroes Rising", { release_date: "2019-12-20" })],
    ["movie:999001", makeTmdbMovie(999001, "My Hero Academia: The Stage", { release_date: "2020-01-01" })],
  ]);

  const { rows } = assembleFranchiseRows({
    curatedEdges: [
      { fromKey: "tv:65930", toKey: "tv:280110", relation: "spinoff", inverseRelation: "original", provenance: "curated" },
    ],
    wikidataDirectEdges: [
      // Self-link should be dropped
      { fromKey: "tv:65930", toKey: "tv:65930", propId: "P156", dir: "out" },
      // Conflicts with curated relation ("sequel" vs curated "spinoff"): curated must win
      { fromKey: "tv:65930", toKey: "tv:280110", propId: "P156", dir: "out" },
      // Stage play should be filtered out
      { fromKey: "tv:65930", toKey: "movie:999001", propId: "P4969", dir: "out" },
    ],
    wikidataFranchiseEdges: [
      { fromKey: "tv:65930", toKey: "movie:592350" },
    ],
    tmdbMap,
  });

  const mha = rows.find((r) => r.sourceKey === "tv:65930");
  assert.ok(mha);
  assert.deepEqual(
    mha.items.map((i) => `${i.mediaType}:${i.tmdbId}:${i.relation}`),
    ["tv:280110:spinoff", "movie:592350:related_movie"]
  );

  const vigilantes = rows.find((r) => r.sourceKey === "tv:280110");
  assert.ok(vigilantes);
  assert.deepEqual(
    vigilantes.items.map((i) => `${i.mediaType}:${i.tmdbId}:${i.relation}`),
    ["tv:65930:original"]
  );

  const heroesRising = rows.find((r) => r.sourceKey === "movie:592350");
  assert.ok(heroesRising);
  assert.deepEqual(
    heroesRising.items.map((i) => `${i.mediaType}:${i.tmdbId}:${i.relation}`),
    ["tv:65930:original"]
  );
});

test("assembleFranchiseRows orders by relevance tier then newest first, and caps at maxItemsPerSource while keeping curated links", () => {
  const tmdbMap = new Map([
    ["tv:100", makeTmdbTv(100, "Main Show", { first_air_date: "2010-01-01" })],
    ["tv:101", makeTmdbTv(101, "Old Original", { first_air_date: "2000-01-01" })],
    ["tv:102", makeTmdbTv(102, "Revival 2026", { first_air_date: "2026-01-01" })],
    ["tv:103", makeTmdbTv(103, "More Seasons 2024", { first_air_date: "2024-01-01" })],
    ["tv:104", makeTmdbTv(104, "Spinoff 2025", { first_air_date: "2025-05-01" })],
    ["tv:105", makeTmdbTv(105, "Spinoff 2021", { first_air_date: "2021-05-01" })],
    ["movie:106", makeTmdbMovie(106, "Continuation Movie 2025", { release_date: "2025-09-01" })],
    ["movie:107", makeTmdbMovie(107, "Special Movie 2023", { release_date: "2023-03-01" })],
  ]);

  const curatedEdges = [
    { fromKey: "tv:101", toKey: "tv:100", relation: "remake", inverseRelation: "original" },
    { fromKey: "tv:100", toKey: "tv:102", relation: "revival", inverseRelation: "original" },
    { fromKey: "tv:100", toKey: "tv:103", relation: "more_seasons", inverseRelation: "original" },
    { fromKey: "tv:100", toKey: "tv:104", relation: "spinoff", inverseRelation: "original" },
    { fromKey: "tv:100", toKey: "tv:105", relation: "spinoff", inverseRelation: "original" },
    { fromKey: "tv:100", toKey: "movie:106", relation: "continuation_movie", inverseRelation: "original" },
    { fromKey: "tv:100", toKey: "movie:107", relation: "special_movie", inverseRelation: "original" },
  ];

  // Add 15 extra P8345 franchise movies to test capping at 12 without evicting curated entries
  const wikidataFranchiseEdges = [];
  for (let i = 0; i < 15; i += 1) {
    const id = 2000 + i;
    tmdbMap.set(`movie:${id}`, makeTmdbMovie(id, `Franchise Film ${i}`, { release_date: `2026-06-${String(i + 1).padStart(2, "0")}` }));
    wikidataFranchiseEdges.push({ fromKey: "tv:100", toKey: `movie:${id}` });
  }

  const { rows } = assembleFranchiseRows({
    curatedEdges,
    wikidataFranchiseEdges,
    tmdbMap,
    maxItemsPerSource: 12,
  });

  const mainRow = rows.find((r) => r.sourceKey === "tv:100");
  assert.ok(mainRow);
  assert.equal(mainRow.items.length, 12);

  // All 7 curated items must survive the cap
  const keptKeys = new Set(mainRow.items.map((i) => `${i.mediaType}:${i.tmdbId}`));
  for (const expected of ["tv:101", "tv:102", "tv:103", "tv:104", "tv:105", "movie:106", "movie:107"]) {
    assert.ok(keptKeys.has(expected), `expected curated item ${expected} to survive cap`);
  }

  // Tier 0 (continuations/revivals/more_seasons) comes first, sorted newest -> oldest
  assert.deepEqual(
    mainRow.items.slice(0, 3).map((i) => `${i.mediaType}:${i.tmdbId}`),
    ["tv:102", "movie:106", "tv:103"]
  );
  // Tier 1 (spinoffs) comes next, sorted newest -> oldest
  assert.deepEqual(
    mainRow.items.slice(3, 5).map((i) => `${i.mediaType}:${i.tmdbId}`),
    ["tv:104", "tv:105"]
  );
  // Tier 4 (original) comes last
  assert.equal(mainRow.items[mainRow.items.length - 1].tmdbId, 101);
});

test("mapWikidataDirectRelation & inferFranchiseSiblingRelation classify directions accurately", () => {
  assert.equal(mapWikidataDirectRelation("P2512", "out", "tv", "tv").relation, "spinoff");
  assert.equal(mapWikidataDirectRelation("P2512", "in", "tv", "tv").relation, "original");
  assert.equal(mapWikidataDirectRelation("P156", "out", "tv", "movie").relation, "continuation_movie");
  assert.equal(mapWikidataDirectRelation("P156", "out", "tv", "tv").relation, "sequel");
  assert.equal(mapWikidataDirectRelation("P155", "out", "tv", "tv").relation, "prequel");
  assert.equal(mapWikidataDirectRelation("P144", "in", "tv", "tv", "The Office", "The Office").relation, "remake");

  assert.equal(
    inferFranchiseSiblingRelation("tv", makeTmdbTv(1, "Show", { first_air_date: "2010-01-01" }), "movie", makeTmdbMovie(2, "Show Movie")),
    "related_movie"
  );
  assert.equal(
    inferFranchiseSiblingRelation("movie", makeTmdbMovie(1, "Film 1", { release_date: "2015-01-01" }), "movie", makeTmdbMovie(2, "Film 2", { release_date: "2018-01-01" })),
    "sequel"
  );
});

test("chunkSyncRows enforces both <= 25 rows and <= 64 KB serialized JSON byte budget", () => {
  const smallRows = Array.from({ length: 60 }, (_, i) => ({
    sourceKey: `tv:${i + 1}`,
    sourceTitle: `Show ${i + 1}`,
    items: [],
  }));
  const byCount = chunkSyncRows(smallRows, { updatedAt: 1700000000000 });
  assert.deepEqual(byCount.map((c) => c.length), [25, 25, 10]);

  // Large rows (~10 KB each) must split well before 25 rows so every payload stays <= 64 KB
  const bigOverview = "x".repeat(9_500);
  const largeRows = Array.from({ length: 15 }, (_, i) => ({
    sourceKey: `tv:${100 + i}`,
    sourceTitle: `Large Show ${i}`,
    items: [
      {
        mediaType: "tv",
        tmdbId: 200 + i,
        title: `Related ${i}`,
        relation: "spinoff",
        overview: bigOverview,
      },
    ],
  }));
  const updatedAt = 1700000000000;
  const byBytes = chunkSyncRows(largeRows, { updatedAt, maxRows: SYNC_CHUNK_SIZE, maxPayloadBytes: SYNC_MAX_PAYLOAD_BYTES });
  assert.ok(byBytes.length >= 3, `expected byte-based splitting into >= 3 chunks, got ${byBytes.length}`);
  assert.equal(byBytes.flat().length, largeRows.length);
  for (const chunk of byBytes) {
    assert.ok(chunk.length <= SYNC_CHUNK_SIZE);
    const payloadBytes = Buffer.byteLength(JSON.stringify({ rows: chunk, updatedAt }), "utf8");
    assert.ok(payloadBytes <= SYNC_MAX_PAYLOAD_BYTES, `chunk exceeded 64 KB: ${payloadBytes} bytes`);
  }
});

test("syncRowsToConvex refuses empty rows without calling runner", () => {
  let called = false;
  assert.throws(
    () =>
      syncRowsToConvex([], {
        prod: true,
        prune: true,
        convexBin: "/fake/convex",
        runner: () => {
          called = true;
        },
        log: () => {},
      }),
    /Refusing to sync empty franchise rows/
  );
  assert.equal(called, false);
});

test("syncRowsToConvex chunks payloads and only calls pruneOlderThan when prune=true", () => {
  const rows = Array.from({ length: 60 }, (_, i) => ({
    sourceKey: `tv:${i + 1}`,
    sourceTitle: `Show ${i + 1}`,
    items: [],
  }));
  assert.deepEqual(chunkArray(rows, SYNC_CHUNK_SIZE).map((c) => c.length), [25, 25, 10]);

  const noPruneCalls = [];
  const noPruneRes = syncRowsToConvex(rows, {
    prod: false,
    prune: false,
    updatedAt: 1700000000000,
    convexBin: "/fake/convex",
    runner: (bin, args) => noPruneCalls.push({ bin, args }),
    log: () => {},
  });
  assert.equal(noPruneRes.batchesSent, 3);
  assert.equal(noPruneRes.pruned, false);
  assert.equal(noPruneCalls.length, 3);
  assert.equal(noPruneCalls[0].args[0], "run");
  assert.equal(noPruneCalls[0].args[1], "franchises:upsertBatch");
  assert.equal(JSON.parse(noPruneCalls[0].args[2]).rows.length, 25);
  assert.equal(JSON.parse(noPruneCalls[0].args[2]).updatedAt, 1700000000000);

  const prodPruneCalls = [];
  const prodRes = syncRowsToConvex(rows.slice(0, 2), {
    prod: true,
    prune: true,
    updatedAt: 1700000001234,
    convexBin: "/fake/convex",
    runner: (bin, args) => prodPruneCalls.push({ bin, args }),
    log: () => {},
  });
  assert.equal(prodRes.pruned, true);
  assert.equal(prodPruneCalls.length, 2);
  assert.equal(prodPruneCalls[0].args[1], "--prod");
  assert.equal(prodPruneCalls[0].args[2], "franchises:upsertBatch");
  assert.equal(prodPruneCalls[1].args[1], "--prod");
  assert.equal(prodPruneCalls[1].args[2], "franchises:pruneOlderThan");
  assert.deepEqual(JSON.parse(prodPruneCalls[1].args[3]), { cutoff: 1700000001234 });
});

test("resolveShouldPrune skips prune on partial/input runs by default and honors --prune / --no-prune", () => {
  // Full run (catalog + Wikidata) prunes by default
  assert.equal(resolveShouldPrune(parseCliArgs(["--catalog", "cat.json", "--sync-dev"])), true);
  // Explicit --no-prune disables pruning even on a full run
  assert.equal(resolveShouldPrune(parseCliArgs(["--catalog", "cat.json", "--sync-dev", "--no-prune"])), false);
  // Partial runs (--skip-wikidata or no --catalog) skip prune by default
  assert.equal(resolveShouldPrune(parseCliArgs(["--catalog", "cat.json", "--skip-wikidata", "--sync-dev"])), false);
  assert.equal(resolveShouldPrune(parseCliArgs(["--sync-dev"])), false);
  // Explicit --prune opts in on partial or --input runs
  assert.equal(resolveShouldPrune(parseCliArgs(["--catalog", "cat.json", "--skip-wikidata", "--sync-dev", "--prune"])), true);
  assert.equal(resolveShouldPrune(parseCliArgs(["--input", "verified.json", "--sync-prod"])), false);
  assert.equal(resolveShouldPrune(parseCliArgs(["--input", "verified.json", "--sync-prod", "--prune"])), true);
});

test("curated.json Daredevil: Born Again <-> Punisher does not mislabel 2025 revival as original on 2017 Punisher", () => {
  const { edges } = loadCuratedConfig(DEFAULT_CURATED_PATH);
  const link = edges.find((e) => e.fromKey === "tv:202555" && e.toKey === "tv:67178");
  assert.ok(link);
  assert.equal(link.relation, "spinoff");
  assert.equal(link.inverseRelation, "spinoff");
});

test("assembleFranchiseRows drops mega-universe release-order P155/P156 chains while keeping same-subfranchise and curated links", () => {
  const tmdbMap = new Map([
    ["tv:138501", makeTmdbTv(138501, "Agatha All Along", { first_air_date: "2024-09-18" })],
    ["tv:202555", makeTmdbTv(202555, "Daredevil: Born Again", { first_air_date: "2025-03-04" })],
    ["tv:85271", makeTmdbTv(85271, "WandaVision", { first_air_date: "2021-01-15" })],
    ["movie:1771", makeTmdbMovie(1771, "Captain America: The First Avenger", { release_date: "2011-07-22" })],
    ["movie:100402", makeTmdbMovie(100402, "Captain America: The Winter Soldier", { release_date: "2014-04-04" })],
  ]);

  const { rows, stats } = assembleFranchiseRows({
    curatedEdges: [
      { fromKey: "tv:85271", toKey: "tv:138501", relation: "spinoff", inverseRelation: "original" },
    ],
    wikidataDirectEdges: [
      // MCU release-order noise: zero shared tokens -> dropped
      { fromKey: "tv:138501", toKey: "tv:202555", propId: "P156", dir: "out" },
      // Same sub-franchise inside MCU: shares "captain" & "america" -> kept
      { fromKey: "movie:1771", toKey: "movie:100402", propId: "P156", dir: "out" },
    ],
    megaUniverseKeys: new Set(["tv:138501", "tv:202555", "tv:85271", "movie:1771", "movie:100402"]),
    tmdbMap,
  });

  const agatha = rows.find((r) => r.sourceKey === "tv:138501");
  assert.deepEqual(
    agatha.items.map((i) => `${i.mediaType}:${i.tmdbId}:${i.relation}`),
    ["tv:85271:original"]
  );
  const cap1 = rows.find((r) => r.sourceKey === "movie:1771");
  assert.deepEqual(
    cap1.items.map((i) => `${i.mediaType}:${i.tmdbId}:${i.relation}`),
    ["movie:100402:sequel"]
  );
  assert.equal(stats.dropped.mega_universe_release_order, 1);
});

test("parseCliArgs rejects conflicting sync/prune flags and defaults sync off", () => {
  const defaults = parseCliArgs(["--catalog", "cat.json", "--output", "out.json"]);
  assert.equal(defaults.syncDev, false);
  assert.equal(defaults.syncProd, false);
  assert.equal(defaults.prune, false);
  assert.equal(defaults.noPrune, false);
  assert.equal(defaults.catalog, "cat.json");
  assert.equal(defaults.output, "out.json");

  assert.throws(() => parseCliArgs(["--sync-dev", "--sync-prod"]), /at most one/);
  assert.throws(() => parseCliArgs(["--prune", "--no-prune"]), /at most one/);
});
