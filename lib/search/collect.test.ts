import assert from "node:assert/strict";
import test from "node:test";
import { collectAnswers } from "./collect";

const after = <T,>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));
const settle = async () => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

function collect(sources: Promise<string[]>[], graceMs = 700) {
  const controller = new AbortController();
  const shown: string[] = [];
  collectAnswers(sources, {
    graceMs,
    signal: controller.signal,
    onAnswers: (found, { first, left, failed }) => shown.push(`${found.flat().join("+") || "nothing"}${first ? "" : " after"}, ${left} left, ${failed} failed`),
  });
  return { shown, controller };
}

test("sources that answer close together are shown once, in their own order", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { shown } = collect([after(300, ["film"]), after(200, ["anime"])]);
  t.mock.timers.tick(200);
  await settle();
  assert.deepEqual(shown, []);
  t.mock.timers.tick(100);
  await settle();
  assert.deepEqual(shown, ["film+anime, 0 left, 0 failed"]);
  t.mock.timers.tick(5000);
  await settle();
  assert.equal(shown.length, 1);
});

test("a source that hangs does not hold up the others, and is added when it answers after all", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { shown } = collect([after(200, ["film"]), after(60_000, ["anime"])]);
  t.mock.timers.tick(200);
  await settle();
  t.mock.timers.tick(700);
  await settle();
  assert.deepEqual(shown, ["film, 1 left, 0 failed"]);
  t.mock.timers.tick(60_000);
  await settle();
  assert.deepEqual(shown.slice(1), ["anime after, 0 left, 0 failed"]);
});

test("nothing found is only said once everyone has answered, and a failure is counted", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { shown } = collect([after(100, []), after(3000, []).then(() => Promise.reject(new Error("down")))]);
  t.mock.timers.tick(2000);
  await settle();
  assert.deepEqual(shown, []);
  t.mock.timers.tick(1000);
  await settle();
  assert.deepEqual(shown, ["nothing, 0 left, 1 failed"]);
});

test("a search that was replaced shows nothing any more", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { shown, controller } = collect([after(100, ["old"]), after(5000, ["older"])]);
  t.mock.timers.tick(100);
  await settle();
  controller.abort();
  t.mock.timers.tick(10_000);
  await settle();
  assert.deepEqual(shown, []);
});
