/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as access from "../access.js";
import type * as accountDeletion from "../accountDeletion.js";
import type * as appUpdates from "../appUpdates.js";
import type * as auth from "../auth.js";
import type * as confirmedReleaseValidator from "../confirmedReleaseValidator.js";
import type * as crons from "../crons.js";
import type * as franchiseValidators from "../franchiseValidators.js";
import type * as franchises from "../franchises.js";
import type * as http from "../http.js";
import type * as lib_accessPolicy from "../lib/accessPolicy.js";
import type * as lib_approvedFunctions from "../lib/approvedFunctions.js";
import type * as lib_authPolicy from "../lib/authPolicy.js";
import type * as lib_detailAirtimes from "../lib/detailAirtimes.js";
import type * as lib_futureWatch from "../lib/futureWatch.js";
import type * as lib_homeScheduleSignalPolicy from "../lib/homeScheduleSignalPolicy.js";
import type * as lib_scheduleCacheIndex from "../lib/scheduleCacheIndex.js";
import type * as lib_scheduleCacheWriter from "../lib/scheduleCacheWriter.js";
import type * as lib_showRefreshVersion from "../lib/showRefreshVersion.js";
import type * as lib_watchlistPushSchedule from "../lib/watchlistPushSchedule.js";
import type * as lists from "../lists.js";
import type * as schedule from "../schedule.js";
import type * as scheduleCacheIndex from "../scheduleCacheIndex.js";
import type * as scheduleConfidence from "../scheduleConfidence.js";
import type * as scheduleWatchConflicts from "../scheduleWatchConflicts.js";
import type * as shareValidators from "../shareValidators.js";
import type * as sharedGameActions from "../sharedGameActions.js";
import type * as sharedGames from "../sharedGames.js";
import type * as shows from "../shows.js";
import type * as stats from "../stats.js";
import type * as suggestions from "../suggestions.js";
import type * as trailers from "../trailers.js";
import type * as watchedEpisodeRanges from "../watchedEpisodeRanges.js";
import type * as watchlistPush from "../watchlistPush.js";
import type * as watchlistWidget from "../watchlistWidget.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  access: typeof access;
  accountDeletion: typeof accountDeletion;
  appUpdates: typeof appUpdates;
  auth: typeof auth;
  confirmedReleaseValidator: typeof confirmedReleaseValidator;
  crons: typeof crons;
  franchiseValidators: typeof franchiseValidators;
  franchises: typeof franchises;
  http: typeof http;
  "lib/accessPolicy": typeof lib_accessPolicy;
  "lib/approvedFunctions": typeof lib_approvedFunctions;
  "lib/authPolicy": typeof lib_authPolicy;
  "lib/detailAirtimes": typeof lib_detailAirtimes;
  "lib/futureWatch": typeof lib_futureWatch;
  "lib/homeScheduleSignalPolicy": typeof lib_homeScheduleSignalPolicy;
  "lib/scheduleCacheIndex": typeof lib_scheduleCacheIndex;
  "lib/scheduleCacheWriter": typeof lib_scheduleCacheWriter;
  "lib/showRefreshVersion": typeof lib_showRefreshVersion;
  "lib/watchlistPushSchedule": typeof lib_watchlistPushSchedule;
  lists: typeof lists;
  schedule: typeof schedule;
  scheduleCacheIndex: typeof scheduleCacheIndex;
  scheduleConfidence: typeof scheduleConfidence;
  scheduleWatchConflicts: typeof scheduleWatchConflicts;
  shareValidators: typeof shareValidators;
  sharedGameActions: typeof sharedGameActions;
  sharedGames: typeof sharedGames;
  shows: typeof shows;
  stats: typeof stats;
  suggestions: typeof suggestions;
  trailers: typeof trailers;
  watchedEpisodeRanges: typeof watchedEpisodeRanges;
  watchlistPush: typeof watchlistPush;
  watchlistWidget: typeof watchlistWidget;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
