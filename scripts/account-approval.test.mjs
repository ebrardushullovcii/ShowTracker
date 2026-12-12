import test from "node:test";
import assert from "node:assert/strict";
import { approveUser, current, getApprovalStatus, listUsers, requireReview, setRegistrationPolicy } from "../convex/access.ts";
import { initializeAccountAccess, registrationRequiresApproval, requireApproved } from "../convex/lib/accessPolicy.ts";
import * as shows from "../convex/shows.ts";
import * as schedule from "../convex/schedule.ts";
import * as watchlistPush from "../convex/watchlistPush.ts";
import * as stats from "../convex/stats.ts";
import * as lists from "../convex/lists.ts";
import * as sharedGameActions from "../convex/sharedGameActions.ts";
import { revoke } from "../convex/sharedGames.ts";

function fixture() {
  const rows = new Map([
    ["owner", { _id: "owner", _creationTime: 1, email: "owner@example.com" }],
    ["existing", { _id: "existing", _creationTime: 2, email: "existing@example.com" }],
    ["pending", { _id: "pending", _creationTime: 3, approvalStatus: "pending", email: "pending@example.com" }],
  ]);
  let settings = null;
  const db = {
    async get(id) { return structuredClone(rows.get(id) ?? null); },
    async patch(id, value) {
      if (id === "settings") settings = { ...settings, ...value };
      else Object.assign(rows.get(id), value);
    },
    async insert(table, value) {
      assert.equal(table, "registrationSettings"); settings = { _id: "settings", ...value }; return "settings";
    },
    query(table) {
      assert.ok(["users", "registrationSettings", "accountDeletions"].includes(table), `Unexpected data read: ${table}`);
      const filters = [];
      const query = {
        withIndex(name, callback) {
          const builder = { eq(key, value) { filters.push([key, value]); return builder; } };
          callback(builder); return query;
        },
        order() { return query; },
        async first() { assert.equal(table, "accountDeletions"); return null; },
        async unique() { assert.equal(table, "registrationSettings"); return settings; },
        async paginate(opts) {
          assert.equal(table, "users"); assert.ok(opts.numItems <= 50); assert.ok(opts.maximumBytesRead <= 256_000);
          return { page: [...rows.values()].filter(row => filters.every(([key, value]) => row[key] === value)).slice(0, opts.numItems), isDone: true, continueCursor: "done" };
        },
      }; return query;
    },
  };
  const context = (userId, claim) => ({
    db, auth: { getUserIdentity: async () => userId ? { subject: `${userId}|session`, showtrackerApproval: claim } : null },
  });
  return { db, rows, context };
}

test("a stale or missing token claim cannot override current account access", async () => {
  const f = fixture();
  for (const claim of [undefined, "approved", "pending"]) {
    await requireApproved(f.context("existing", claim));
    for (const userId of ["pending", "deleted"]) {
      const ctx = f.context(userId, claim);
      await assert.rejects(requireApproved(ctx), /awaiting approval/);
      await assert.rejects(requireApproved({
        auth: ctx.auth, runQuery: (_ref, args) => getApprovalStatus._handler(ctx, args),
      }), /awaiting approval/);
    }
  }
  await assert.rejects(requireApproved({ auth: { getUserIdentity: async () => null } }), /Sign in/);
});

test("every app data query, mutation and action rejects pending users before entering its handler", async () => {
  const f = fixture(); let checked = 0;
  for (const module of [shows, schedule, watchlistPush, stats, lists, sharedGameActions, { revoke }]) {
    for (const fn of Object.values(module)) {
      if (!fn?.isPublic || !fn._handler) continue;
      const ctx = fn.isAction
        ? { auth: f.context("pending", "pending").auth, runQuery: async () => "pending" }
        : f.context("pending", "pending");
      await assert.rejects(fn._handler(ctx, {}), /awaiting approval/);
      checked++;
    }
  }
  assert.ok(checked >= 60, `Expected coverage of public app endpoints, got ${checked}`);
});

test("legacy and auto-approved guest sessions stay blocked even when registration is open", async () => {
  const f = fixture();
  const previous = process.env.SHOWTRACKER_ADMIN_USER_IDS;
  process.env.SHOWTRACKER_ADMIN_USER_IDS = "owner";
  try {
    const owner = f.context("owner", "approved");
    await setRegistrationPolicy._handler(owner, { requireApproval: false });
    for (const approvalStatus of [undefined, "approved"]) {
      f.rows.set("guest", { _id: "guest", isAnonymous: true, approvalStatus });
      const guest = f.context("guest", approvalStatus);
      const access = await current._handler(guest, {});
      assert.equal(access.isGuest, true);
      assert.equal(access.status, "pending");
      await assert.rejects(lists.getUserLists._handler(guest, {}), /awaiting approval/);
      await assert.rejects(approveUser._handler(owner, { userId: "guest" }), /unavailable/);
    }
    const account = f.context("existing", "approved");
    await requireApproved(account);
    await requireReview._handler(owner, { userId: "existing" });
    await assert.rejects(requireApproved(account), /awaiting approval/);
    await approveUser._handler(owner, { userId: "existing" });
    await requireApproved(account);
    await assert.rejects(requireReview._handler(owner, { userId: "owner" }), /non-owner/);
  } finally {
    if (previous === undefined) delete process.env.SHOWTRACKER_ADMIN_USER_IDS;
    else process.env.SHOWTRACKER_ADMIN_USER_IDS = previous;
  }
});

test("existing email accounts keep access and new registrations obey policy", async () => {
  const f = fixture();
  await initializeAccountAccess(f.context(null), { userId: "existing", existingUserId: "existing", provider: { id: "password" } });
  assert.equal(f.rows.get("existing").approvalStatus, undefined);
  await initializeAccountAccess(f.context(null), { userId: "pending", existingUserId: null, provider: { id: "password" } });
  assert.equal(f.rows.get("pending").approvalStatus, "pending");
  await assert.rejects(initializeAccountAccess(f.context(null), { userId: "pending", existingUserId: null, provider: { id: "anonymous" } }), /Guest access is disabled/);
});

test("the obsolete rollout flag cannot open registration without an owner decision", async () => {
  const previousDefault = process.env.SHOWTRACKER_REQUIRE_APPROVAL_BY_DEFAULT;
  const previousOwner = process.env.SHOWTRACKER_ADMIN_USER_IDS;
  process.env.SHOWTRACKER_REQUIRE_APPROVAL_BY_DEFAULT = "false";
  process.env.SHOWTRACKER_ADMIN_USER_IDS = "owner";
  try {
    const f = fixture();
    const owner = f.context("owner", "approved");
    assert.equal(await registrationRequiresApproval(owner), true);
    await initializeAccountAccess(owner, { userId: "existing", existingUserId: null, provider: { id: "password" } });
    assert.equal(f.rows.get("existing").approvalStatus, "pending");
    await assert.rejects(initializeAccountAccess(owner, { userId: "pending", existingUserId: null, provider: { id: "anonymous" } }), /Guest access is disabled/);

    await setRegistrationPolicy._handler(owner, { requireApproval: false });
    assert.equal(await registrationRequiresApproval(owner), false);
    await assert.rejects(initializeAccountAccess(owner, { userId: "guest", existingUserId: null, provider: { id: "anonymous" } }), /Guest access is disabled/);
    await setRegistrationPolicy._handler(owner, { requireApproval: true });
    assert.equal(await registrationRequiresApproval(owner), true);
    await assert.rejects(initializeAccountAccess(owner, { userId: "pending", existingUserId: null, provider: { id: "anonymous" } }), /Guest access is disabled/);
  } finally {
    if (previousDefault === undefined) delete process.env.SHOWTRACKER_REQUIRE_APPROVAL_BY_DEFAULT;
    else process.env.SHOWTRACKER_REQUIRE_APPROVAL_BY_DEFAULT = previousDefault;
    if (previousOwner === undefined) delete process.env.SHOWTRACKER_ADMIN_USER_IDS;
    else process.env.SHOWTRACKER_ADMIN_USER_IDS = previousOwner;
  }
});

test("only trusted owner IDs can see users, approve accounts or change registration", async () => {
  const previous = process.env.SHOWTRACKER_ADMIN_USER_IDS;
  process.env.SHOWTRACKER_ADMIN_USER_IDS = "owner";
  try {
    const f = fixture();
    // A caller-controlled email/name is never an administrative credential.
    f.rows.get("pending").email = "owner@example.com";
    for (const userId of [null, "existing", "pending"]) {
      const ctx = f.context(userId, userId === "pending" ? "pending" : "approved");
      await assert.rejects(listUsers._handler(ctx, { filter: "all", paginationOpts: { cursor: null, numItems: 25 } }), /Owner access/);
      await assert.rejects(approveUser._handler(ctx, { userId: "pending" }), /Owner access/);
      await assert.rejects(setRegistrationPolicy._handler(ctx, { requireApproval: false }), /Owner access/);
    }
    const owner = f.context("owner", "approved");
    const result = await listUsers._handler(owner, { filter: "pending", paginationOpts: { cursor: null, numItems: 1000 } });
    assert.deepEqual(result.page.map(user => user.id), ["pending"]);
    await approveUser._handler(owner, { userId: "pending" });
    const approvedAt = f.rows.get("pending").approvedAt;
    await approveUser._handler(owner, { userId: "pending" });
    assert.equal(f.rows.get("pending").approvedAt, approvedAt);
    await requireApproved(f.context("pending", "pending"));
    await requireApproved({ auth: f.context("pending", "pending").auth, runQuery: async () => "approved" });
    await setRegistrationPolicy._handler(owner, { requireApproval: false });
    await initializeAccountAccess(owner, { userId: "existing", existingUserId: null, provider: { id: "password" } });
    assert.equal(f.rows.get("existing").approvalStatus, "approved");
  } finally {
    if (previous === undefined) delete process.env.SHOWTRACKER_ADMIN_USER_IDS;
    else process.env.SHOWTRACKER_ADMIN_USER_IDS = previous;
  }
});
