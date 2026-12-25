import assert from "node:assert/strict";
import test from "node:test";
import { clearUntilDone, MAX_CLEAR_PASSES } from "./clear-until-done";

function passes(...results: ({ removedCount: number; hitCap?: boolean } | Error)[]) {
  let calls = 0;
  return {
    get calls() { return calls; },
    run: async () => {
      const result = results[Math.min(calls++, results.length - 1)];
      if (result instanceof Error) throw result;
      return result;
    },
  };
}

test("capped passes continue until the server is done", async () => {
  const server = passes({ removedCount: 2000, hitCap: true }, { removedCount: 2000, hitCap: true }, { removedCount: 7, hitCap: false });
  assert.deepEqual(await clearUntilDone(server.run), { removedCount: 4007, passes: 3, hitCap: false });
  assert.equal(server.calls, 3);
});

test("one call is enough without a cap, also when the server leaves hitCap out", async () => {
  for (const result of [{ removedCount: 12, hitCap: false }, { removedCount: 0 }]) {
    const server = passes(result);
    await clearUntilDone(server.run);
    assert.equal(server.calls, 1);
  }
});

test("a pass that removes nothing ends the loop", async () => {
  const server = passes({ removedCount: 2000, hitCap: true }, { removedCount: 0, hitCap: true });
  assert.deepEqual(await clearUntilDone(server.run), { removedCount: 2000, passes: 2, hitCap: true });
  assert.equal(server.calls, 2);
});

test("a server that always reports the cap is asked a limited number of times", async () => {
  const server = passes({ removedCount: 2000, hitCap: true });
  assert.equal((await clearUntilDone(server.run)).hitCap, true);
  assert.equal(server.calls, MAX_CLEAR_PASSES);
  const short = passes({ removedCount: 1, hitCap: true });
  await clearUntilDone(short.run, 3);
  assert.equal(short.calls, 3);
});

test("an error reaches the caller and nothing is called after it", async () => {
  const failure = new Error("offline");
  const first = passes(failure);
  await assert.rejects(clearUntilDone(first.run), failure);
  assert.equal(first.calls, 1);
  const second = passes({ removedCount: 2000, hitCap: true }, failure);
  await assert.rejects(clearUntilDone(second.run), failure);
  assert.equal(second.calls, 2);
});
