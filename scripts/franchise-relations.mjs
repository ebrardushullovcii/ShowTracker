#!/usr/bin/env node
/**
 * Verified TMDB franchise-relationship discovery, curation, and Convex sync pipeline.
 *
 * Combines curated high-signal links (`lib/franchise/curated.json`) with Wikidata SPARQL
 * discovery (`P144`, `P4969`, `P155`, `P156`, `P2512`, `P8345` mapped via `P4983`/`P4947`),
 * live-verifies every candidate against TMDB, applies strict quality guardrails, emits
 * bidirectional Convex-ready rows, and optionally syncs to Convex (`--sync-dev` / `--sync-prod`).
 *
 * Usage:
 *   node scripts/franchise-relations.mjs \
 *     --catalog path/to/catalog.json \
 *     --output path/to/verified-franchise-links.json
 *
 *   node scripts/franchise-relations.mjs --input path/to/verified-franchise-links.json --sync-dev
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

export const DEFAULT_CURATED_PATH = path.join(REPO_ROOT, "lib", "franchise", "curated.json");
export const MAX_ITEMS_PER_SOURCE = 12;
export const SYNC_CHUNK_SIZE = 25;
export const SYNC_MAX_PAYLOAD_BYTES = 64 * 1024;
export const WIKIDATA_SPARQL_ENDPOINT = "https://query.wikidata.org/sparql";
export const WIKIDATA_USER_AGENT = "ShowTrackerFranchiseBuilder/1.0 (https://showtracker.app)";
export const TMDB_BASE_URL = "https://api.themoviedb.org/3";
export const TMDB_POSTER_BASE = "https://image.tmdb.org/t/p/w500";
export const TMDB_BACKDROP_BASE = "https://image.tmdb.org/t/p/w780";

export const ALLOWED_RELATIONS = new Set([
  "spinoff",
  "revival",
  "sequel",
  "prequel",
  "continuation_movie",
  "special_movie",
  "more_seasons",
  "remake",
  "original",
  "related_movie",
]);

/** Lower tier number = higher relevance in UI ordering. */
export const RELATION_TIER = {
  more_seasons: 0,
  revival: 0,
  continuation_movie: 0,
  sequel: 0,
  spinoff: 1,
  special_movie: 2,
  related_movie: 2,
  remake: 3,
  original: 4,
  prequel: 4,
};

/** Fine-grained tie-breaker inside Tier 0 if dates are missing/equal. */
export const RELATION_DIRECTNESS = {
  more_seasons: 9,
  revival: 8,
  continuation_movie: 7,
  sequel: 6,
  spinoff: 5,
  special_movie: 4,
  related_movie: 3,
  remake: 2,
  prequel: 1,
  original: 0,
};

/** Edge source provenance priority (higher wins during deduplication). */
export const PROVENANCE_PRIORITY = {
  curated: 100,
  wikidata_p2512: 60,
  wikidata_p156: 55,
  wikidata_p155: 55,
  wikidata_p4969: 45,
  wikidata_p144: 40,
  wikidata_p8345: 20,
};

/**
 * Wikidata QIDs representing giant publisher/studio/umbrella groupings rather than
 * tight show/movie franchises. Excluded from P8345 sibling expansion.
 */
export const EXCLUDED_FRANCHISE_QIDS = new Set([
  "Q931597", // Marvel Comics
  "Q2924461", // DC Comics
  "Q173496", // Marvel Universe
  "Q131566", // Walt Disney
  "Q7414", // The Walt Disney Company
  "Q127552", // Pixar
  "Q2484680", // Disney Princess
  "Q189378", // Weekly Shonen Jump
  "Q156316", // Studio Ghibli
  "Q642878", // Marvel Cinematic Universe (handled via direct + curated links)
  "Q18281265", // DC Extended Universe (handled via direct + curated links)
  "Q116546095", // DC Universe (handled via direct + curated links)
  "Q19801972", // Sony's Spider-Man Universe
  "Q462", // Star Wars (handled via direct + curated links)
  "Q1092", // Star Trek (huge umbrella; handled via direct links)
  "Q2695156", // Batman (huge umbrella; handled via direct + curated links)
  "Q79037", // Spider-Man (huge umbrella; handled via direct links)
  "Q79015", // Superman (huge umbrella)
  "Q864", // Pokemon (huge umbrella; handled via direct links)
  "Q192199", // Scooby-Doo (huge umbrella; handled via direct links)
  "Q621596", // Looney Tunes
  "Q207960", // Tom and Jerry
  "Q180756", // Barbie
  "Q248468", // James Bond
  "Q2146908", // Arrowverse
  "Q19798734", // MonsterVerse
  "Q22970091", // The Conjuring Universe
  "Q20646910", // Wizarding World
  "Q1062041", // Middle-earth
  "Q1751870", // Detective Conan
  "Q235311", // Doraemon
  "Q1145764", // Crayon Shin-chan
  "Q1142095", // Kamen Rider
  "Q213250", // Super Sentai
  "Q220982", // Power Rangers
  "Q1065812", // Ultraman
  "Q192556", // Gundam
  "Q19090", // Transformers
  "Q223685", // Teenage Mutant Ninja Turtles
  "Q857518", // Lego
  "Q151883", // Disney Television Animation
]);

/**
 * Shared cinematic-universe QIDs where Wikidata editors often chain unrelated entries
 * via P155/P156 purely by release order (e.g., Thor -> Captain America, WandaVision -> Falcon).
 */
export const MEGA_UNIVERSE_QIDS = new Set([
  "Q642878", // Marvel Cinematic Universe
  "Q18281265", // DC Extended Universe
  "Q116546095", // DC Universe
  "Q19801972", // Sony's Spider-Man Universe
  "Q2146908", // Arrowverse
  "Q173496", // Marvel Universe
  "Q931597", // Marvel Comics
  "Q2924461", // DC Comics
  "Q462", // Star Wars
  "Q1092", // Star Trek
]);

/** Max TMDB-linked works allowed in a single P8345 franchise cluster for sibling expansion. */
export const MAX_P8345_CLUSTER_SIZE = 32;

const TALK_NEWS_GENRE_IDS = new Set([10767, 10763]); // Talk, News
const DOCUMENTARY_GENRE_ID = 99;
const EXCLUDED_TV_TYPES = new Set(["talk show", "news"]);

const NOISE_TITLE_PATTERNS = [
  /\b(the stage|on stage|stage play|live on stage|musical:? live|stage adaptation)\b/i,
  /\bthe musical\b(?!\s*:\s*the series)/i,
  /\b(live in concert|in concert|symphony concert|orchestra live|live tour)\b/i,
  /\b(official podcast|\bpodcast\b|aftershow|after show|talking bad|talking dead|talking saul|after the thrones|the last drive-in)\b/i,
  /\b(making of|behind the scenes|inside the episode|inside the dojo|sneak peek|featurette|employee training|recap special|bonus stage|disney gallery|marvel studios:? assembled|netflix afterparty)\b/i,
  /\b(\d+(?:st|nd|rd|th)\s+(?:anniversary|celebration)|a tribute|reunion special)\b/i,
  /^untitled\b/i,
  /\b(xxx|porno|\bporn\b|adult parody|xxx parody|winter is cumming)\b/i,
  /\b(motion comic|super deformed shorts|chibi shorts|fan ?kai|fan film|fan edit)\b/i,
  /\bfortnite\s*x\b/i,
];

const ADULT_TITLE_PATTERN = /\b(xxx|porno|\bporn\b|winter is cumming)\b/i;

const GENERIC_TITLE_STOPWORDS = new Set([
  "the", "of", "and", "a", "an", "in", "to", "for", "on", "at", "by", "with", "from",
  "part", "movie", "film", "series", "show", "marvel", "marvels", "dc", "disney",
  "star", "wars", "trek", "story", "adventures", "tales", "chronicles",
]);

export function significantTitleTokens(title) {
  return new Set(
    normalizeTitle(title)
      .split(" ")
      .filter((w) => w.length > 2 && !GENERIC_TITLE_STOPWORDS.has(w))
  );
}

export function hasSharedTitleToken(titleA, titleB) {
  const tokensA = significantTitleTokens(titleA);
  const tokensB = significantTitleTokens(titleB);
  for (const token of tokensA) {
    if (tokensB.has(token)) return true;
  }
  return false;
}

export function loadEnvFile(fileName, cwd = REPO_ROOT) {
  const filePath = path.resolve(cwd, fileName);
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const eqIndex = trimmed.indexOf("=");
    const key = trimmed.slice(0, eqIndex).trim();
    const value = trimmed.slice(eqIndex + 1).trim().replace(/^['"]|['"]$/g, "");
    if (key && process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function formatKey(mediaType, tmdbId) {
  if (mediaType !== "tv" && mediaType !== "movie") {
    throw new Error(`Invalid mediaType: ${mediaType}`);
  }
  const id = Number(tmdbId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`Invalid tmdbId: ${tmdbId}`);
  }
  return `${mediaType}:${id}`;
}

export function parseKey(key) {
  if (typeof key !== "string") return null;
  const match = key.trim().match(/^(tv|movie):(\d+)$/);
  if (!match) return null;
  const tmdbId = Number.parseInt(match[2], 10);
  if (!Number.isInteger(tmdbId) || tmdbId <= 0) return null;
  return { mediaType: match[1], tmdbId };
}

export function normalizeTitle(title) {
  return String(title || "")
    .toLowerCase()
    .replace(/['’`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function getInverseRelation(relation, fromMediaType = "tv", toMediaType = "tv") {
  switch (relation) {
    case "spinoff":
    case "revival":
    case "more_seasons":
    case "remake":
    case "continuation_movie":
    case "special_movie":
      return "original";
    case "sequel":
      return "prequel";
    case "prequel":
      return "sequel";
    case "related_movie":
      return fromMediaType === "tv" ? "original" : "related_movie";
    case "original":
      if (fromMediaType === "tv" && toMediaType === "movie") return "related_movie";
      return "spinoff";
    default:
      throw new Error(`Unsupported relation: ${relation}`);
  }
}

export function chunkArray(items, chunkSize = SYNC_CHUNK_SIZE) {
  if (!Array.isArray(items)) return [];
  if (!Number.isInteger(chunkSize) || chunkSize <= 0) {
    throw new Error(`Invalid chunkSize: ${chunkSize}`);
  }
  const chunks = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

/**
 * Evaluates whether a TMDB TV/Movie record passes quality guardrails.
 * Returns `{ ok: true }` or `{ ok: false, reason: string }`.
 */
export function evaluateTmdbCandidate(tmdb, {
  mediaType,
  isCurated = false,
  sourceIsDocumentary = false,
  enforceDocumentaryMatch = true,
  sourceOriginalLanguage = null,
  sourceTitle = "",
  denylistKeys = new Set(),
} = {}) {
  if (!tmdb || typeof tmdb !== "object") {
    return { ok: false, reason: "missing_record" };
  }
  const id = Number(tmdb.id);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, reason: "invalid_id" };
  }
  const key = `${mediaType}:${id}`;
  if (tmdb.adult === true) {
    return { ok: false, reason: "adult_flag" };
  }
  const title = String(mediaType === "tv" ? tmdb.name ?? "" : tmdb.title ?? "").trim();
  if (!title) {
    return { ok: false, reason: "missing_title" };
  }
  if (ADULT_TITLE_PATTERN.test(title)) {
    return { ok: false, reason: "adult_title" };
  }
  if (typeof tmdb.poster_path !== "string" || !tmdb.poster_path.trim()) {
    return { ok: false, reason: "missing_poster" };
  }

  // Curated links still enforce non-adult, valid title, and poster presence,
  // but bypass heuristic Wikidata noise filters.
  if (isCurated) {
    return { ok: true };
  }

  if (denylistKeys.has(key)) {
    return { ok: false, reason: "denylisted_key" };
  }

  const genreIds = Array.isArray(tmdb.genres)
    ? tmdb.genres.map((g) => g?.id).filter((g) => typeof g === "number")
    : Array.isArray(tmdb.genre_ids)
      ? tmdb.genre_ids.filter((g) => typeof g === "number")
      : [];

  for (const gid of genreIds) {
    if (TALK_NEWS_GENRE_IDS.has(gid)) {
      return { ok: false, reason: "talk_or_news_genre" };
    }
  }

  if (mediaType === "tv" && typeof tmdb.type === "string" && EXCLUDED_TV_TYPES.has(tmdb.type.trim().toLowerCase())) {
    return { ok: false, reason: "talk_or_news_type" };
  }

  const isDoc = genreIds.includes(DOCUMENTARY_GENRE_ID);
  if (enforceDocumentaryMatch && isDoc !== sourceIsDocumentary) {
    return { ok: false, reason: "documentary_noise" };
  }

  for (const pattern of NOISE_TITLE_PATTERNS) {
    if (pattern.test(title)) {
      return { ok: false, reason: "noise_title" };
    }
  }

  // Drop LEGO tie-ins discovered via Wikidata for non-LEGO franchises (keep LEGO franchises & Unikitty).
  if (
    sourceTitle &&
    /\blego\b/i.test(title) &&
    !/\b(lego|unikitty|ninjago)\b/i.test(sourceTitle)
  ) {
    return { ok: false, reason: "lego_tiein_noise" };
  }

  // Drop micro-shorts / promos / commercials discovered via Wikidata movies (< 35 min).
  if (mediaType === "movie" && typeof tmdb.runtime === "number" && tmdb.runtime > 0 && tmdb.runtime < 35) {
    return { ok: false, reason: "short_movie_runtime" };
  }

  // Drop obscure foreign localized remakes/knockoffs (different original language & < 100 votes).
  const targetLang = typeof tmdb.original_language === "string" ? tmdb.original_language.trim() : "";
  const voteCount = typeof tmdb.vote_count === "number" ? tmdb.vote_count : 0;
  if (
    sourceOriginalLanguage &&
    targetLang &&
    sourceOriginalLanguage !== targetLang &&
    voteCount < 100
  ) {
    return { ok: false, reason: "low_signal_foreign_adaptation" };
  }

  // Drop old zero-signal entries (usually knockoffs, fan uploads, or bad Wikidata mappings)
  // while preserving upcoming 2025-2027 releases that legitimately have 0 votes before launch.
  const rawDate = String(mediaType === "tv" ? tmdb.first_air_date ?? "" : tmdb.release_date ?? "").trim();
  const status = String(tmdb.status ?? "").trim().toLowerCase();
  const isUpcomingStatus = status === "planned" || status === "in production" || status === "post production" || status === "rumored";
  if (voteCount < 3) {
    if (!rawDate && !isUpcomingStatus) {
      return { ok: false, reason: "low_signal_undated" };
    }
    if (rawDate && rawDate < "2025-06-01") {
      return { ok: false, reason: "low_signal_old" };
    }
  }

  return { ok: true };
}

/**
 * Normalizes a live TMDB record into the exact Convex `franchiseItem` shape.
 * Optional fields are omitted (never `null`) when absent.
 */
export function buildFranchiseItem(mediaType, tmdb, relation) {
  if (!ALLOWED_RELATIONS.has(relation)) {
    throw new Error(`Invalid relation: ${relation}`);
  }
  const title = String(mediaType === "tv" ? tmdb.name ?? "" : tmdb.title ?? "").trim();
  const item = {
    mediaType,
    tmdbId: Number(tmdb.id),
    title,
    relation,
  };

  if (typeof tmdb.poster_path === "string" && tmdb.poster_path.trim()) {
    item.posterUrl = `${TMDB_POSTER_BASE}${tmdb.poster_path.trim()}`;
  }
  if (typeof tmdb.backdrop_path === "string" && tmdb.backdrop_path.trim()) {
    item.backdropUrl = `${TMDB_BACKDROP_BASE}${tmdb.backdrop_path.trim()}`;
  }
  const rawDate = mediaType === "tv" ? tmdb.first_air_date : tmdb.release_date;
  if (typeof rawDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(rawDate.trim())) {
    item.firstAired = rawDate.trim();
  }
  if (typeof tmdb.overview === "string" && tmdb.overview.trim()) {
    item.overview = tmdb.overview.trim();
  }
  if (Array.isArray(tmdb.genres) && tmdb.genres.length > 0) {
    const genres = tmdb.genres
      .map((g) => (typeof g?.name === "string" ? g.name.trim() : ""))
      .filter(Boolean);
    const genreIds = tmdb.genres
      .map((g) => g?.id)
      .filter((id) => typeof id === "number" && Number.isInteger(id));
    if (genres.length > 0) item.genres = genres;
    if (genreIds.length > 0) item.genreIds = genreIds;
  }
  if (typeof tmdb.vote_average === "number" && Number.isFinite(tmdb.vote_average) && tmdb.vote_average > 0) {
    item.rating = Math.round(tmdb.vote_average * 10) / 10;
  }
  if (typeof tmdb.vote_count === "number" && Number.isFinite(tmdb.vote_count) && tmdb.vote_count > 0) {
    item.voteCount = Math.floor(tmdb.vote_count);
  }
  if (typeof tmdb.original_language === "string" && tmdb.original_language.trim()) {
    item.originalLanguage = tmdb.original_language.trim();
  }
  const countries = Array.isArray(tmdb.origin_country) && tmdb.origin_country.length > 0
    ? tmdb.origin_country
    : Array.isArray(tmdb.production_countries)
      ? tmdb.production_countries.map((c) => c?.iso_3166_1)
      : [];
  const cleanCountries = [...new Set(countries.filter((c) => typeof c === "string" && c.trim()).map((c) => c.trim()))];
  if (cleanCountries.length > 0) {
    item.originCountry = cleanCountries;
  }

  return item;
}

/**
 * Loads and validates curated links and denylists from `lib/franchise/curated.json`.
 */
export function loadCuratedConfig(curatedPath = DEFAULT_CURATED_PATH) {
  const raw = JSON.parse(fs.readFileSync(curatedPath, "utf8"));
  const denylistKeys = new Set(Array.isArray(raw?.denylist?.keys) ? raw.denylist.keys : []);
  const denylistPairs = new Set();
  if (Array.isArray(raw?.denylist?.pairs)) {
    for (const pair of raw.denylist.pairs) {
      if (Array.isArray(pair) && pair.length === 2) {
        denylistPairs.add(`${pair[0]}|${pair[1]}`);
      }
    }
  }

  const edges = [];
  for (const franchise of raw?.franchises ?? []) {
    for (const link of franchise?.links ?? []) {
      const from = parseKey(link.from);
      const to = parseKey(link.to);
      if (!from || !to) {
        throw new Error(`Invalid curated key in "${franchise.name}": ${link.from} -> ${link.to}`);
      }
      if (!ALLOWED_RELATIONS.has(link.relation)) {
        throw new Error(`Invalid curated relation "${link.relation}" in "${franchise.name}"`);
      }
      const inverse = link.inverse ?? getInverseRelation(link.relation, from.mediaType, to.mediaType);
      if (!ALLOWED_RELATIONS.has(inverse)) {
        throw new Error(`Invalid curated inverse relation "${inverse}" in "${franchise.name}"`);
      }
      if (link.from === link.to) continue;
      edges.push({
        fromKey: link.from,
        toKey: link.to,
        relation: link.relation,
        inverseRelation: inverse,
        provenance: "curated",
        franchiseName: franchise.name,
      });
    }
  }

  return { edges, denylistKeys, denylistPairs };
}

/**
 * Maps a Wikidata direct property (`P2512`, `P156`, `P155`, `P4969`, `P144`) + direction
 * into our allowed relation enum.
 */
export function mapWikidataDirectRelation(propId, dir, srcMediaType, dstMediaType, srcTitle = "", dstTitle = "") {
  const sameName = srcTitle && dstTitle && normalizeTitle(srcTitle) === normalizeTitle(dstTitle);
  switch (propId) {
    case "P2512": // has spin-off
      return {
        relation: dir === "out" ? "spinoff" : "original",
        provenance: "wikidata_p2512",
      };
    case "P156": // followed by
      return {
        relation: dir === "out"
          ? (srcMediaType === "tv" && dstMediaType === "movie" ? "continuation_movie" : "sequel")
          : "prequel",
        provenance: "wikidata_p156",
      };
    case "P155": // follows
      return {
        relation: dir === "out"
          ? "prequel"
          : (srcMediaType === "tv" && dstMediaType === "movie" ? "continuation_movie" : "sequel"),
        provenance: "wikidata_p155",
      };
    case "P4969": // derivative work
      if (dir === "in") return { relation: "original", provenance: "wikidata_p4969" };
      if (srcMediaType === "tv" && dstMediaType === "movie") {
        return { relation: "related_movie", provenance: "wikidata_p4969" };
      }
      return { relation: sameName ? "remake" : "spinoff", provenance: "wikidata_p4969" };
    case "P144": // based on
      if (dir === "out") return { relation: "original", provenance: "wikidata_p144" };
      if (srcMediaType === "tv" && dstMediaType === "movie") {
        return { relation: "related_movie", provenance: "wikidata_p144" };
      }
      return { relation: sameName ? "remake" : "spinoff", provenance: "wikidata_p144" };
    default:
      return null;
  }
}

/**
 * Classifies a Wikidata P8345 (shared media franchise) sibling pair using verified TMDB metadata.
 */
export function inferFranchiseSiblingRelation(srcMediaType, srcTmdb, dstMediaType, dstTmdb) {
  const srcDate = String(srcMediaType === "tv" ? srcTmdb?.first_air_date ?? "" : srcTmdb?.release_date ?? "");
  const dstDate = String(dstMediaType === "tv" ? dstTmdb?.first_air_date ?? "" : dstTmdb?.release_date ?? "");
  const srcTitle = srcMediaType === "tv" ? srcTmdb?.name ?? "" : srcTmdb?.title ?? "";
  const dstTitle = dstMediaType === "tv" ? dstTmdb?.name ?? "" : dstTmdb?.title ?? "";

  if (srcMediaType === "tv" && dstMediaType === "movie") {
    return "related_movie";
  }
  if (srcMediaType === "movie" && dstMediaType === "tv") {
    if (srcDate && dstDate && dstDate < srcDate) return "original";
    return "spinoff";
  }
  if (srcMediaType === "movie" && dstMediaType === "movie") {
    if (srcDate && dstDate) {
      if (dstDate > srcDate) return "sequel";
      if (dstDate < srcDate) return "prequel";
    }
    return "related_movie";
  }
  // tv <-> tv
  const sameName = srcTitle && dstTitle && normalizeTitle(srcTitle) === normalizeTitle(dstTitle);
  if (sameName) {
    if (srcDate && dstDate && dstDate < srcDate) return "original";
    return "remake";
  }
  if (srcDate && dstDate && dstDate < srcDate) {
    return "original";
  }
  return "spinoff";
}

/**
 * Compares two candidate items for ordering within a source's related list.
 */
export function compareFranchiseCandidates(a, b) {
  const tierDiff = (RELATION_TIER[a.item.relation] ?? 99) - (RELATION_TIER[b.item.relation] ?? 99);
  if (tierDiff !== 0) return tierDiff;

  // Newest first within tier
  const dateA = a.item.firstAired ?? "";
  const dateB = b.item.firstAired ?? "";
  if (dateA !== dateB) return dateB.localeCompare(dateA);

  // More direct relation tie-breaker
  const dirDiff = (RELATION_DIRECTNESS[b.item.relation] ?? 0) - (RELATION_DIRECTNESS[a.item.relation] ?? 0);
  if (dirDiff !== 0) return dirDiff;

  // Curated before Wikidata-only
  const provDiff = (PROVENANCE_PRIORITY[b.provenance] ?? 0) - (PROVENANCE_PRIORITY[a.provenance] ?? 0);
  if (provDiff !== 0) return provDiff;

  // Higher vote count first
  const votesDiff = (b.item.voteCount ?? 0) - (a.item.voteCount ?? 0);
  if (votesDiff !== 0) return votesDiff;

  // Deterministic final tie-breaker
  return `${a.item.mediaType}:${a.item.tmdbId}`.localeCompare(`${b.item.mediaType}:${b.item.tmdbId}`);
}

/**
 * Builds deduplicated, bidirectional, quality-filtered, ordered, and capped franchise rows.
 * Pure function — accepts pre-fetched `tmdbMap` (`Map<key, tmdbRecord>`), curated edges,
 * Wikidata direct edges, and Wikidata franchise sibling edges.
 */
export function assembleFranchiseRows({
  curatedEdges = [],
  wikidataDirectEdges = [],
  wikidataFranchiseEdges = [],
  megaUniverseKeys = new Set(),
  tmdbMap = new Map(),
  denylistKeys = new Set(),
  denylistPairs = new Set(),
  maxItemsPerSource = MAX_ITEMS_PER_SOURCE,
}) {
  // Map<sourceKey, Map<targetKey, { relation, provenance }>>
  const directedGraph = new Map();
  const droppedStats = new Map();

  const recordDrop = (reason) => {
    droppedStats.set(reason, (droppedStats.get(reason) ?? 0) + 1);
  };

  const addDirected = (fromKey, toKey, relation, provenance) => {
    if (fromKey === toKey) {
      recordDrop("self_link");
      return;
    }
    if (provenance !== "curated" && denylistPairs.has(`${fromKey}|${toKey}`)) {
      recordDrop("denylisted_pair");
      return;
    }
    if (!ALLOWED_RELATIONS.has(relation)) {
      recordDrop("invalid_relation");
      return;
    }
    let targets = directedGraph.get(fromKey);
    if (!targets) {
      targets = new Map();
      directedGraph.set(fromKey, targets);
    }
    const existing = targets.get(toKey);
    const nextPrio = PROVENANCE_PRIORITY[provenance] ?? 0;
    const prevPrio = existing ? (PROVENANCE_PRIORITY[existing.provenance] ?? 0) : -1;
    if (!existing || nextPrio > prevPrio) {
      targets.set(toKey, { relation, provenance });
    }
  };

  // 1. Curated bidirectional edges (highest priority)
  for (const edge of curatedEdges) {
    const fromParsed = parseKey(edge.fromKey);
    const toParsed = parseKey(edge.toKey);
    if (!fromParsed || !toParsed) continue;
    const inverse = edge.inverseRelation ?? getInverseRelation(edge.relation, fromParsed.mediaType, toParsed.mediaType);
    addDirected(edge.fromKey, edge.toKey, edge.relation, "curated");
    addDirected(edge.toKey, edge.fromKey, inverse, "curated");
  }

  // 2. Wikidata direct edges (bidirectional)
  for (const edge of wikidataDirectEdges) {
    const fromParsed = parseKey(edge.fromKey);
    const toParsed = parseKey(edge.toKey);
    if (!fromParsed || !toParsed) continue;
    const fromTmdb = tmdbMap.get(edge.fromKey);
    const toTmdb = tmdbMap.get(edge.toKey);
    const fromTitle = fromParsed.mediaType === "tv" ? fromTmdb?.name ?? "" : fromTmdb?.title ?? "";
    const toTitle = toParsed.mediaType === "tv" ? toTmdb?.name ?? "" : toTmdb?.title ?? "";

    // In giant shared universes (MCU, DCEU, Star Wars, Arrowverse, etc.), Wikidata P155/P156
    // often chains unrelated entries purely by release order (e.g. Thor -> Captain America,
    // Agatha All Along -> Daredevil: Born Again). Drop those unless titles share a sub-franchise token.
    if (
      (edge.propId === "P155" || edge.propId === "P156") &&
      (megaUniverseKeys.has(edge.fromKey) || megaUniverseKeys.has(edge.toKey)) &&
      fromTitle &&
      toTitle &&
      !hasSharedTitleToken(fromTitle, toTitle)
    ) {
      recordDrop("mega_universe_release_order");
      continue;
    }

    const mapped = mapWikidataDirectRelation(edge.propId, edge.dir, fromParsed.mediaType, toParsed.mediaType, fromTitle, toTitle);
    if (!mapped) continue;
    addDirected(edge.fromKey, edge.toKey, mapped.relation, mapped.provenance);
    const inverse = getInverseRelation(mapped.relation, fromParsed.mediaType, toParsed.mediaType);
    addDirected(edge.toKey, edge.fromKey, inverse, mapped.provenance);
  }

  // 3. Wikidata P8345 franchise sibling edges (bidirectional)
  for (const edge of wikidataFranchiseEdges) {
    const fromParsed = parseKey(edge.fromKey);
    const toParsed = parseKey(edge.toKey);
    if (!fromParsed || !toParsed) continue;
    const fromTmdb = tmdbMap.get(edge.fromKey);
    const toTmdb = tmdbMap.get(edge.toKey);
    if (!fromTmdb || !toTmdb) continue;
    const fwdRel = inferFranchiseSiblingRelation(fromParsed.mediaType, fromTmdb, toParsed.mediaType, toTmdb);
    const revRel = inferFranchiseSiblingRelation(toParsed.mediaType, toTmdb, fromParsed.mediaType, fromTmdb);
    addDirected(edge.fromKey, edge.toKey, fwdRel, "wikidata_p8345");
    addDirected(edge.toKey, edge.fromKey, revRel, "wikidata_p8345");
  }

  const rows = [];
  let curatedEdgeCount = 0;
  let wikidataDirectEdgeCount = 0;
  let wikidataFranchiseEdgeCount = 0;

  for (const [sourceKey, targetMap] of directedGraph.entries()) {
    const sourceParsed = parseKey(sourceKey);
    const sourceTmdb = tmdbMap.get(sourceKey);
    if (!sourceParsed || !sourceTmdb) {
      recordDrop("unverified_source");
      continue;
    }
    const sourceHasCurated = [...targetMap.values()].some((v) => v.provenance === "curated");
    const sourceCheck = evaluateTmdbCandidate(sourceTmdb, {
      mediaType: sourceParsed.mediaType,
      isCurated: sourceHasCurated,
      enforceDocumentaryMatch: false,
      denylistKeys,
    });
    if (!sourceCheck.ok) {
      recordDrop(`source_${sourceCheck.reason}`);
      continue;
    }

    const sourceTitle = String(sourceParsed.mediaType === "tv" ? sourceTmdb.name ?? "" : sourceTmdb.title ?? "").trim();
    const sourceGenreIds = Array.isArray(sourceTmdb.genres) ? sourceTmdb.genres.map((g) => g?.id) : [];
    const sourceIsDocumentary = sourceGenreIds.includes(DOCUMENTARY_GENRE_ID);
    const sourceOriginalLanguage = typeof sourceTmdb.original_language === "string" ? sourceTmdb.original_language.trim() : null;

    const verifiedCandidates = [];
    for (const [targetKey, meta] of targetMap.entries()) {
      const targetParsed = parseKey(targetKey);
      const targetTmdb = tmdbMap.get(targetKey);
      if (!targetParsed || !targetTmdb) {
        recordDrop("unverified_target");
        continue;
      }
      const isCurated = meta.provenance === "curated";
      const targetCheck = evaluateTmdbCandidate(targetTmdb, {
        mediaType: targetParsed.mediaType,
        isCurated,
        sourceIsDocumentary,
        enforceDocumentaryMatch: true,
        sourceOriginalLanguage,
        sourceTitle,
        denylistKeys,
      });
      if (!targetCheck.ok) {
        recordDrop(`target_${targetCheck.reason}`);
        continue;
      }
      const item = buildFranchiseItem(targetParsed.mediaType, targetTmdb, meta.relation);
      verifiedCandidates.push({
        targetKey,
        item,
        provenance: meta.provenance,
      });
    }

    if (verifiedCandidates.length === 0) continue;

    // Prioritize curated & direct links when capping so broad P8345 clusters never evict them.
    let selected = verifiedCandidates;
    if (verifiedCandidates.length > maxItemsPerSource) {
      const curated = verifiedCandidates.filter((c) => c.provenance === "curated").sort(compareFranchiseCandidates);
      const direct = verifiedCandidates
        .filter((c) => c.provenance !== "curated" && c.provenance !== "wikidata_p8345")
        .sort(compareFranchiseCandidates);
      const franchise = verifiedCandidates
        .filter((c) => c.provenance === "wikidata_p8345")
        .sort(compareFranchiseCandidates);
      selected = [...curated, ...direct, ...franchise].slice(0, maxItemsPerSource);
    }

    selected.sort(compareFranchiseCandidates);

    for (const entry of selected) {
      if (entry.provenance === "curated") curatedEdgeCount += 1;
      else if (entry.provenance === "wikidata_p8345") wikidataFranchiseEdgeCount += 1;
      else wikidataDirectEdgeCount += 1;
    }

    rows.push({
      sourceKey,
      sourceTitle,
      items: selected.map((entry) => entry.item),
    });
  }

  rows.sort((a, b) => a.sourceKey.localeCompare(b.sourceKey));

  return {
    rows,
    stats: {
      sourceCount: rows.length,
      edgeCount: rows.reduce((sum, r) => sum + r.items.length, 0),
      curatedEdgeCount,
      wikidataDirectEdgeCount,
      wikidataFranchiseEdgeCount,
      dropped: Object.fromEntries([...droppedStats.entries()].sort((a, b) => b[1] - a[1])),
    },
  };
}

// ---------------------------------------------------------------------------
// Live Network Fetchers (Wikidata SPARQL & TMDB API)
// ---------------------------------------------------------------------------

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, options = {}, { retries = 4, baseDelayMs = 800, label = url } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45_000);
      const response = await fetch(url, { ...options, signal: controller.signal });
      clearTimeout(timeout);
      if (response.status === 404) {
        return { status: 404, data: null };
      }
      if (response.status === 429 || response.status >= 500) {
        const retryAfter = Number.parseInt(response.headers.get("retry-after") || "", 10);
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0
          ? retryAfter * 1000
          : baseDelayMs * Math.pow(2, attempt);
        if (attempt < retries) {
          await sleep(Math.min(waitMs, 15_000));
          continue;
        }
      }
      if (!response.ok) {
        const body = await response.text().catch(() => "");
        throw new Error(`HTTP ${response.status} for ${label}: ${body.slice(0, 240)}`);
      }
      return { status: response.status, data: await response.json() };
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        await sleep(baseDelayMs * Math.pow(2, attempt));
        continue;
      }
    }
  }
  throw lastError;
}

async function runSparql(query) {
  const { data } = await fetchWithRetry(
    WIKIDATA_SPARQL_ENDPOINT,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/sparql-results+json",
        "User-Agent": WIKIDATA_USER_AGENT,
      },
      body: new URLSearchParams({ query }),
    },
    { retries: 4, baseDelayMs: 1200, label: "wikidata-sparql" }
  );
  return data?.results?.bindings ?? [];
}

/**
 * Queries Wikidata SPARQL for direct relations (`P144`, `P4969`, `P155`, `P156`, `P2512`)
 * and media franchises (`P8345`) for all catalog items.
 */
export async function discoverWikidataRelations(catalogItems, { batchSize = 100, log = console.error } = {}) {
  const tvIds = [...new Set(catalogItems.filter((x) => x.mediaType === "tv").map((x) => String(x.tmdbId)))];
  const movieIds = [...new Set(catalogItems.filter((x) => x.mediaType === "movie").map((x) => String(x.tmdbId)))];

  const directEdges = [];
  // Map<franchiseQid, { label: string, catalogKeys: Set<string> }>
  const franchiseSeeds = new Map();
  const megaUniverseKeys = new Set();

  async function queryMediaType(mediaType, ids) {
    const tmdbProp = mediaType === "tv" ? "wdt:P4983" : "wdt:P4947";
    const batches = chunkArray(ids, batchSize);
    for (let i = 0; i < batches.length; i += 1) {
      const batch = batches[i];
      const values = batch.map((id) => `"${id}"`).join(" ");

      // Pass 1: direct relations (out + in)
      const directQuery = `
        SELECT DISTINCT ?srcTmdb ?prop ?dir ?dstTv ?dstMovie WHERE {
          VALUES ?srcTmdb { ${values} }
          ?src ${tmdbProp} ?srcTmdb .
          {
            VALUES ?prop { wdt:P144 wdt:P4969 wdt:P155 wdt:P156 wdt:P2512 }
            ?src ?prop ?dst .
            BIND("out" AS ?dir)
          } UNION {
            VALUES ?prop { wdt:P144 wdt:P4969 wdt:P155 wdt:P156 wdt:P2512 }
            ?dst ?prop ?src .
            BIND("in" AS ?dir)
          }
          FILTER(?src != ?dst)
          OPTIONAL { ?dst wdt:P4983 ?dstTv . }
          OPTIONAL { ?dst wdt:P4947 ?dstMovie . }
          FILTER(BOUND(?dstTv) || BOUND(?dstMovie))
        }
      `;
      const directRows = await runSparql(directQuery);
      for (const row of directRows) {
        const srcId = Number.parseInt(row.srcTmdb?.value, 10);
        if (!Number.isInteger(srcId) || srcId <= 0) continue;
        const fromKey = `${mediaType}:${srcId}`;
        const propId = row.prop?.value?.split("/").pop();
        const dir = row.dir?.value;
        if (!propId || (dir !== "out" && dir !== "in")) continue;
        if (row.dstTv?.value && /^\d+$/.test(row.dstTv.value)) {
          directEdges.push({ fromKey, toKey: `tv:${Number.parseInt(row.dstTv.value, 10)}`, propId, dir });
        }
        if (row.dstMovie?.value && /^\d+$/.test(row.dstMovie.value)) {
          directEdges.push({ fromKey, toKey: `movie:${Number.parseInt(row.dstMovie.value, 10)}`, propId, dir });
        }
      }

      // Pass 2a: collect P8345 franchise QIDs for catalog items
      const franchiseSeedQuery = `
        SELECT DISTINCT ?srcTmdb ?franchise ?franchiseLabel WHERE {
          VALUES ?srcTmdb { ${values} }
          ?src ${tmdbProp} ?srcTmdb .
          ?src wdt:P8345 ?franchise .
          OPTIONAL { ?franchise rdfs:label ?franchiseLabel . FILTER(LANG(?franchiseLabel) = "en") }
        }
      `;
      const frRows = await runSparql(franchiseSeedQuery);
      for (const row of frRows) {
        const srcId = Number.parseInt(row.srcTmdb?.value, 10);
        const qid = row.franchise?.value?.split("/").pop();
        if (!Number.isInteger(srcId) || srcId <= 0 || !qid || !/^Q\d+$/.test(qid)) continue;
        const srcKey = `${mediaType}:${srcId}`;
        if (MEGA_UNIVERSE_QIDS.has(qid)) {
          megaUniverseKeys.add(srcKey);
        }
        if (EXCLUDED_FRANCHISE_QIDS.has(qid)) continue;
        let entry = franchiseSeeds.get(qid);
        if (!entry) {
          entry = { label: row.franchiseLabel?.value ?? qid, catalogKeys: new Set() };
          franchiseSeeds.set(qid, entry);
        }
        entry.catalogKeys.add(srcKey);
      }

      if ((i + 1) % 4 === 0 || i === batches.length - 1) {
        log(`  [wikidata:${mediaType}] batch ${i + 1}/${batches.length} (direct=${directEdges.length}, franchises=${franchiseSeeds.size})`);
      }
      await sleep(200);
    }
  }

  await queryMediaType("tv", tvIds);
  await queryMediaType("movie", movieIds);

  // Pass 2b: fetch TMDB-linked members for each discovered P8345 franchise QID
  const franchiseQids = [...franchiseSeeds.keys()];
  const franchiseMembers = new Map(); // Map<qid, Set<key>>
  const qidBatches = chunkArray(franchiseQids, 40);
  for (let i = 0; i < qidBatches.length; i += 1) {
    const batch = qidBatches[i];
    const values = batch.map((qid) => `wd:${qid}`).join(" ");
    const memberQuery = `
      SELECT DISTINCT ?franchise ?dstTv ?dstMovie WHERE {
        VALUES ?franchise { ${values} }
        ?dst wdt:P8345 ?franchise .
        OPTIONAL { ?dst wdt:P4983 ?dstTv . }
        OPTIONAL { ?dst wdt:P4947 ?dstMovie . }
        FILTER(BOUND(?dstTv) || BOUND(?dstMovie))
      }
    `;
    const rows = await runSparql(memberQuery);
    for (const row of rows) {
      const qid = row.franchise?.value?.split("/").pop();
      if (!qid) continue;
      let set = franchiseMembers.get(qid);
      if (!set) {
        set = new Set();
        franchiseMembers.set(qid, set);
      }
      if (row.dstTv?.value && /^\d+$/.test(row.dstTv.value)) {
        set.add(`tv:${Number.parseInt(row.dstTv.value, 10)}`);
      }
      if (row.dstMovie?.value && /^\d+$/.test(row.dstMovie.value)) {
        set.add(`movie:${Number.parseInt(row.dstMovie.value, 10)}`);
      }
    }
    await sleep(200);
  }

  // Convert tight P8345 franchise clusters into sibling edges anchored on catalog items
  const franchiseEdges = [];
  const skippedLargeFranchises = [];
  for (const [qid, seed] of franchiseSeeds.entries()) {
    const members = franchiseMembers.get(qid);
    if (!members || members.size < 2) continue;
    if (members.size > MAX_P8345_CLUSTER_SIZE) {
      skippedLargeFranchises.push({ qid, label: seed.label, size: members.size });
      continue;
    }
    for (const srcKey of seed.catalogKeys) {
      for (const dstKey of members) {
        if (srcKey === dstKey) continue;
        franchiseEdges.push({ fromKey: srcKey, toKey: dstKey, franchiseQid: qid, franchiseLabel: seed.label });
      }
    }
  }

  if (skippedLargeFranchises.length > 0) {
    skippedLargeFranchises.sort((a, b) => b.size - a.size);
    log(`  [wikidata:p8345] skipped ${skippedLargeFranchises.length} oversized franchise clusters (>${MAX_P8345_CLUSTER_SIZE} items): ` +
      skippedLargeFranchises.slice(0, 12).map((f) => `${f.label}(${f.qid}:${f.size})`).join(", "));
  }

  return { directEdges, franchiseEdges, megaUniverseKeys, skippedLargeFranchises };
}

/**
 * Live-verifies every unique TMDB key against `/tv/{id}` or `/movie/{id}` with bounded concurrency.
 */
export async function fetchTmdbDetailsBatch(keys, { apiKey, concurrency = 10, log = console.error } = {}) {
  if (!apiKey) {
    throw new Error("Missing EXPO_PUBLIC_TMDB_API_KEY in environment or .env.local");
  }
  const uniqueKeys = [...new Set(keys)];
  const tmdbMap = new Map();
  let completed = 0;
  let missing = 0;
  let cursor = 0;

  async function worker() {
    while (cursor < uniqueKeys.length) {
      const idx = cursor;
      cursor += 1;
      const key = uniqueKeys[idx];
      const parsed = parseKey(key);
      if (!parsed) continue;
      const url = `${TMDB_BASE_URL}/${parsed.mediaType}/${parsed.tmdbId}?api_key=${encodeURIComponent(apiKey)}&language=en-US`;
      try {
        const { status, data } = await fetchWithRetry(url, {}, { retries: 3, baseDelayMs: 500, label: key });
        if (status === 200 && data && Number(data.id) === parsed.tmdbId) {
          tmdbMap.set(key, data);
        } else {
          missing += 1;
        }
      } catch (err) {
        missing += 1;
        log(`  [tmdb] failed ${key}: ${err.message}`);
      }
      completed += 1;
      if (completed % 250 === 0 || completed === uniqueKeys.length) {
        log(`  [tmdb] verified ${completed}/${uniqueKeys.length} (found=${tmdbMap.size}, missing=${missing})`);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, uniqueKeys.length)) }, () => worker()));
  return tmdbMap;
}

// ---------------------------------------------------------------------------
// Convex Sync (only invoked when --sync-dev or --sync-prod is passed)
// ---------------------------------------------------------------------------

/**
 * Chunks rows for `franchises:upsertBatch` respecting both max row count (`<= 25`)
 * and serialized JSON UTF-8 byte size (`<= 64 KB`) so `execFileSync` argv stays well
 * below Linux `MAX_ARG_STRLEN` (128 KB).
 */
export function chunkSyncRows(rows, {
  updatedAt = Date.now(),
  maxRows = SYNC_CHUNK_SIZE,
  maxPayloadBytes = SYNC_MAX_PAYLOAD_BYTES,
} = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return [];
  if (!Number.isInteger(maxRows) || maxRows <= 0) {
    throw new Error(`Invalid maxRows: ${maxRows}`);
  }
  if (!Number.isInteger(maxPayloadBytes) || maxPayloadBytes <= 0) {
    throw new Error(`Invalid maxPayloadBytes: ${maxPayloadBytes}`);
  }

  const chunks = [];
  let current = [];

  for (const row of rows) {
    const candidate = [...current, row];
    const bytes = Buffer.byteLength(JSON.stringify({ rows: candidate, updatedAt }), "utf8");
    if (current.length > 0 && (candidate.length > maxRows || bytes > maxPayloadBytes)) {
      chunks.push(current);
      current = [row];
    } else {
      current = candidate;
    }
  }
  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

/**
 * Determines whether a sync run should invoke `franchises:pruneOlderThan`.
 * Defaults to true ONLY on full verified runs (catalog + Wikidata).
 * Partial runs (`--skip-wikidata`, missing `--catalog`) and `--input` runs never
 * prune unless `--prune` is explicitly passed; `--no-prune` always skips pruning.
 */
export function resolveShouldPrune(opts = {}) {
  if (opts.noPrune) return false;
  if (opts.prune) return true;
  if (opts.input) return false;
  if (opts.skipWikidata || !opts.catalog) return false;
  return true;
}

export function syncRowsToConvex(rows, {
  prod = false,
  prune = false,
  chunkSize = SYNC_CHUNK_SIZE,
  maxPayloadBytes = SYNC_MAX_PAYLOAD_BYTES,
  updatedAt = Date.now(),
  convexBin = path.join(REPO_ROOT, "node_modules", ".bin", "convex"),
  runner = execFileSync,
  log = console.error,
} = {}) {
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error("Refusing to sync empty franchise rows (0 rows); aborting before upsertBatch/pruneOlderThan.");
  }

  const chunks = chunkSyncRows(rows, { updatedAt, maxRows: chunkSize, maxPayloadBytes });
  const envFlags = prod ? ["--prod"] : [];
  let batchesSent = 0;

  for (let i = 0; i < chunks.length; i += 1) {
    const payload = JSON.stringify({ rows: chunks[i], updatedAt });
    const args = ["run", ...envFlags, "franchises:upsertBatch", payload];
    runner(convexBin, args, { cwd: REPO_ROOT, stdio: "inherit" });
    batchesSent += 1;
    log(
      `  [convex:${prod ? "prod" : "dev"}] upserted batch ${i + 1}/${chunks.length} (${chunks[i].length} rows, ${Buffer.byteLength(payload, "utf8")} bytes)`
    );
  }

  if (prune) {
    const prunePayload = JSON.stringify({ cutoff: updatedAt });
    const pruneArgs = ["run", ...envFlags, "franchises:pruneOlderThan", prunePayload];
    runner(convexBin, pruneArgs, { cwd: REPO_ROOT, stdio: "inherit" });
    log(`  [convex:${prod ? "prod" : "dev"}] triggered franchises:pruneOlderThan (cutoff=${updatedAt})`);
  } else {
    log(`  [convex:${prod ? "prod" : "dev"}] skipped franchises:pruneOlderThan (pass --prune to prune stale rows)`);
  }

  return { batchesSent, rowCount: rows.length, updatedAt, prod, pruned: prune };
}

// ---------------------------------------------------------------------------
// CLI Argument Parsing & Main Runner
// ---------------------------------------------------------------------------

export function parseCliArgs(argv) {
  const opts = {
    catalog: null,
    curated: DEFAULT_CURATED_PATH,
    output: null,
    input: null,
    skipWikidata: false,
    syncDev: false,
    syncProd: false,
    prune: false,
    noPrune: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--catalog") opts.catalog = argv[++i];
    else if (arg === "--curated") opts.curated = argv[++i];
    else if (arg === "--output") opts.output = argv[++i];
    else if (arg === "--input") opts.input = argv[++i];
    else if (arg === "--skip-wikidata") opts.skipWikidata = true;
    else if (arg === "--sync-dev") opts.syncDev = true;
    else if (arg === "--sync-prod") opts.syncProd = true;
    else if (arg === "--prune") opts.prune = true;
    else if (arg === "--no-prune") opts.noPrune = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else throw new Error(`Unknown CLI argument: ${arg}`);
  }

  if (opts.syncDev && opts.syncProd) {
    throw new Error("Pass at most one of --sync-dev or --sync-prod");
  }
  if (opts.prune && opts.noPrune) {
    throw new Error("Pass at most one of --prune or --no-prune");
  }
  return opts;
}

async function main() {
  loadEnvFile(".env");
  loadEnvFile(".env.local");

  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(
      "Usage: node scripts/franchise-relations.mjs [--catalog <path>] [--curated <path>] [--output <path>] [--skip-wikidata] [--input <verified.json>] [--sync-dev|--sync-prod] [--prune|--no-prune]"
    );
    return;
  }

  let rows;
  if (opts.input) {
    rows = JSON.parse(fs.readFileSync(path.resolve(opts.input), "utf8"));
    console.error(`Loaded ${rows.length} pre-verified rows from ${opts.input}`);
  } else {
    const apiKey = process.env.EXPO_PUBLIC_TMDB_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("EXPO_PUBLIC_TMDB_API_KEY is required (set in env or .env.local)");
    }

    const { edges: curatedEdges, denylistKeys, denylistPairs } = loadCuratedConfig(path.resolve(opts.curated));
    console.error(`Loaded ${curatedEdges.length} curated bidirectional link pairs from ${opts.curated}`);

    let wikidataDirectEdges = [];
    let wikidataFranchiseEdges = [];
    let megaUniverseKeys = new Set();

    if (!opts.skipWikidata && opts.catalog) {
      const catalog = JSON.parse(fs.readFileSync(path.resolve(opts.catalog), "utf8"));
      console.error(`Running Wikidata SPARQL discovery over ${catalog.length} catalog titles...`);
      const discovered = await discoverWikidataRelations(catalog);
      wikidataDirectEdges = discovered.directEdges;
      wikidataFranchiseEdges = discovered.franchiseEdges;
      megaUniverseKeys = discovered.megaUniverseKeys;
      console.error(
        `Wikidata discovered ${wikidataDirectEdges.length} raw direct edges and ${wikidataFranchiseEdges.length} raw P8345 edges (${megaUniverseKeys.size} mega-universe titles)`
      );
    }

    // Collect every unique TMDB key needed for live verification
    const allKeys = new Set();
    for (const edge of curatedEdges) {
      allKeys.add(edge.fromKey);
      allKeys.add(edge.toKey);
    }
    for (const edge of wikidataDirectEdges) {
      allKeys.add(edge.fromKey);
      allKeys.add(edge.toKey);
    }
    for (const edge of wikidataFranchiseEdges) {
      allKeys.add(edge.fromKey);
      allKeys.add(edge.toKey);
    }

    console.error(`Live-verifying ${allKeys.size} unique TMDB titles...`);
    const tmdbMap = await fetchTmdbDetailsBatch([...allKeys], { apiKey });

    // Confirm every curated TMDB ID verified cleanly
    const missingCurated = [];
    for (const edge of curatedEdges) {
      if (!tmdbMap.has(edge.fromKey)) missingCurated.push(edge.fromKey);
      if (!tmdbMap.has(edge.toKey)) missingCurated.push(edge.toKey);
    }
    if (missingCurated.length > 0) {
      throw new Error(`Curated TMDB IDs failed live verification: ${[...new Set(missingCurated)].join(", ")}`);
    }

    const result = assembleFranchiseRows({
      curatedEdges,
      wikidataDirectEdges,
      wikidataFranchiseEdges,
      megaUniverseKeys,
      tmdbMap,
      denylistKeys,
      denylistPairs,
    });
    rows = result.rows;
    console.error("Build summary:", JSON.stringify(result.stats, null, 2));

    if (opts.output) {
      const outPath = path.resolve(opts.output);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, `${JSON.stringify(rows, null, 2)}\n`, "utf8");
      console.error(`Wrote ${rows.length} verified rows to ${outPath}`);
    }
  }

  if (opts.syncDev || opts.syncProd) {
    syncRowsToConvex(rows, { prod: opts.syncProd, prune: resolveShouldPrune(opts) });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exit(1);
  });
}
