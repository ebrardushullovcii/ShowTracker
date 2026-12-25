import assert from "node:assert/strict";
import test from "node:test";
import { reorderListItems } from "../convex/lists.ts";
import { database } from "./convex-test-db.mjs";

function fixture() {
  const instance = database({
    users: [{ _id: "owner" }],
    customLists: [{ _id: "list", userId: "owner", showIds: ["a", "b"] }],
  });
  const ctx = { db: instance.db, auth: { getUserIdentity: async () => ({ subject: "owner|session" }) } };
  const reorder = showIds => reorderListItems._handler(ctx, { listId: "list", showIds });
  return { instance, reorder };
}

test("reorder rejects repeated, missing or unknown shows before writing", async () => {
  const { instance, reorder } = fixture();
  for (const ids of [["a", "b", "a"], ["b", "b"], ["a"], ["a", "c"]]) {
    await assert.rejects(reorder(ids), /Invalid reorder/);
  }
  assert.equal(instance.writes, 0);
});

test("reorder saves a valid permutation and returns success", async () => {
  const { instance, reorder } = fixture();
  assert.deepEqual(await reorder(["b", "a"]), { success: true });
  assert.equal(instance.writes, 1);
  assert.deepEqual(instance.tables.customLists[0].showIds, ["b", "a"]);
});
