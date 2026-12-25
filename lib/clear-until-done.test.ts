import assert from "node:assert/strict";
import test from "node:test";
import { clearUntilDone, IncompleteClearError, MAX_CLEAR_PASSES, runFranchiseClear } from "./clear-until-done";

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

test("runFranchiseClear rolls back when pass 1 fails, and reconciles from server after committed progress or cap", async () => {
  // 1. Pass 1 rejects with zero committed deletes -> rollback only.
  {
    const events: string[] = [];
    const server = passes(new Error("offline"));
    await assert.rejects(
      runFranchiseClear({
        clearPass: server.run,
        onComplete: () => events.push("complete"),
        onRollback: () => events.push("rollback"),
        onPartialReconcile: () => events.push("reconcile"),
      }),
      /offline/
    );
    assert.deepEqual(events, ["rollback"]);
  }

  // 2. Pass 1 commits 2,000 deletes and pass 2 throws -> reconcile, never rollback stale snapshot.
  {
    const events: string[] = [];
    const server = passes({ removedCount: 2000, hitCap: true }, new Error("timeout"));
    await assert.rejects(
      runFranchiseClear({
        clearPass: server.run,
        onComplete: () => events.push("complete"),
        onRollback: () => events.push("rollback"),
        onPartialReconcile: () => events.push("reconcile"),
      }),
      /timeout/
    );
    assert.deepEqual(events, ["reconcile"]);
  }

  // 3. Exhausted passes while hitCap remains true -> reconcile and reject as incomplete.
  {
    const events: string[] = [];
    const server = passes({ removedCount: 2000, hitCap: true });
    await assert.rejects(
      runFranchiseClear({
        clearPass: server.run,
        maxPasses: 3,
        onComplete: () => events.push("complete"),
        onRollback: () => events.push("rollback"),
        onPartialReconcile: () => events.push("reconcile"),
      }),
      (error) => error instanceof IncompleteClearError && error.removedCount === 6000 && error.passes === 3
    );
    assert.deepEqual(events, ["reconcile"]);
  }

  // 4. Zero progress with hitCap: true -> reconcile and reject as incomplete.
  {
    const events: string[] = [];
    const server = passes({ removedCount: 2000, hitCap: true }, { removedCount: 0, hitCap: true });
    await assert.rejects(
      runFranchiseClear({
        clearPass: server.run,
        onComplete: () => events.push("complete"),
        onRollback: () => events.push("rollback"),
        onPartialReconcile: () => events.push("reconcile"),
      }),
      IncompleteClearError
    );
    assert.deepEqual(events, ["reconcile"]);
  }

  // 5. Exact-cap pass followed by empty confirmation -> confirmed complete.
  {
    const events: string[] = [];
    const server = passes({ removedCount: 2000, hitCap: true }, { removedCount: 0, hitCap: false });
    const result = await runFranchiseClear({
      clearPass: server.run,
      onComplete: ({ removedCount, passes: count }) => events.push(`complete:${removedCount}:${count}`),
      onRollback: () => events.push("rollback"),
      onPartialReconcile: () => events.push("reconcile"),
    });
    assert.deepEqual(result, { removedCount: 2000, passes: 2, hitCap: false });
    assert.deepEqual(events, ["complete:2000:2"]);
  }
});
