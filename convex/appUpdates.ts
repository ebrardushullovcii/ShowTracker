import { v } from "convex/values";
import { parseIosUpdatePolicy } from "../lib/ios-update-policy";
import { query } from "./_generated/server";

// Public even before sign-in. The only values exposed are public release numbers.
export const iosPolicy = query({
  args: {},
  returns: v.union(v.null(), v.object({ latest: v.string(), minimum: v.optional(v.string()) })),
  handler: () => parseIosUpdatePolicy(process.env.IOS_UPDATE_POLICY),
});
