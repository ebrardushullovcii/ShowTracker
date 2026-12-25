import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { added, parse, waitFor } from "./wait-for.mjs";

const script = fileURLToPath(new URL("./wait-for.mjs", import.meta.url));

function scratch(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "wait-for-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function freePort() {
  return new Promise(resolve => {
    const probe = http.createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => resolve(port));
    });
  });
}

function cli(args) {
  return new Promise(resolve => {
    execFile(process.execPath, [script, ...args], (error, stdout, stderr) => resolve({ code: error?.code ?? 0, stdout, stderr }));
  });
}

test("arguments become conditions, and modifiers attach to the condition before them", () => {
  const options = parse(["--timeout", "5", "--port", "8081", "--url", "http://x/status", "--text", "running", "--log", "m.log", "--match", "Bundled", "--fail", "error", "--from-start", "--gone-port", "9", "--file", "a.png", "--cmd", "true"]);
  assert.equal(options.timeout, 5);
  assert.equal(options.interval, 0.25);
  assert.deepEqual(options.conditions.map(condition => condition.type), ["port", "url", "log", "port", "file", "cmd"]);
  assert.deepEqual(options.conditions[0], { type: "port", port: 8081, open: true });
  assert.deepEqual(options.conditions[1], { type: "url", url: "http://x/status", text: "running" });
  assert.equal(options.conditions[2].match.source, "Bundled");
  assert.equal(options.conditions[2].fail.source, "error");
  assert.equal(options.conditions[2].fromStart, true);
  assert.equal(options.conditions[3].open, false);
  for (const bad of [[], ["--port"], ["--port", "x"], ["--port", "1.5"], ["--timeout", "Infinity", "--file", "a"], ["--match", "a"], ["--text", "a"], ["--log", "a.log"], ["--timeout", "0", "--port", "1"], ["--nope", "1"]]) {
    assert.throws(() => parse(bad), Error, bad.join(" "));
  }
});

test("only text added after the offset is read, and a replaced file is read from the top", t => {
  const file = path.join(scratch(t), "a.log");
  assert.deepEqual(added(file, 0), { text: "", offset: 0 });
  writeFileSync(file, "old line\n");
  assert.deepEqual(added(file, 9), { text: "", offset: 9 });
  appendFileSync(file, "new line\n");
  assert.deepEqual(added(file, 9), { text: "new line\n", offset: 9 });
  writeFileSync(file, "x\n");
  assert.deepEqual(added(file, 9), { text: "x\n", offset: 0 });
});

test("a server that starts late is seen as soon as it answers, by port and by URL", async t => {
  const port = await freePort();
  const server = http.createServer((request, response) => response.end("packager-status:running"));
  t.after(() => server.close());
  setTimeout(() => server.listen(port, "127.0.0.1"), 300);
  const result = await waitFor({
    interval: 0.05,
    timeout: 10,
    conditions: [{ type: "port", port, open: true }, { type: "url", url: `http://127.0.0.1:${port}/status`, text: "running" }],
  });
  assert.equal(result.status, "ready");
  assert.ok(result.seconds >= 0.25 && result.seconds < 5, `took ${result.seconds}s`);

  const wrongText = await waitFor({ interval: 0.05, timeout: 0.3, conditions: [{ type: "url", url: `http://127.0.0.1:${port}/`, text: "absent" }] });
  assert.equal(wrongText.status, "timeout");
  assert.match(wrongText.states[0], /answered without "absent"/);

  await new Promise(resolve => server.close(resolve));
  const gone = await waitFor({ interval: 0.05, timeout: 5, conditions: [{ type: "port", port, open: false }] });
  assert.equal(gone.status, "ready");
});

test("a log line counts only if written after the wait began, unless the whole file is asked for", async t => {
  const file = path.join(scratch(t), "metro.log");
  writeFileSync(file, "iOS Bundled 900ms (earlier run)\n");
  const stale = await waitFor({ interval: 0.05, timeout: 0.3, conditions: [{ type: "log", file, match: /Bundled/ }] });
  assert.equal(stale.status, "timeout");
  const whole = await waitFor({ interval: 0.05, timeout: 1, conditions: [{ type: "log", file, match: /Bundled/, fromStart: true }] });
  assert.equal(whole.status, "ready");

  setTimeout(() => appendFileSync(file, "iOS Bundled 1200ms index.js (1998 modules)\nhalf a li"), 200);
  const fresh = await waitFor({ interval: 0.05, timeout: 10, conditions: [{ type: "log", file, match: /Bundled \d+ms/ }] });
  assert.equal(fresh.status, "ready");
  assert.match(fresh.states[0], /Bundled 1200ms/);
  assert.ok(fresh.seconds < 5);

  const partial = await waitFor({ interval: 0.05, timeout: 0.3, conditions: [{ type: "log", file, match: /half a li/ }] });
  assert.equal(partial.status, "timeout", "a line still being written is not matched");

  setTimeout(() => appendFileSync(file, "ne\nUnable to resolve module ./missing\n"), 100);
  const broken = await waitFor({ interval: 0.05, timeout: 10, conditions: [{ type: "log", file, match: /Bundled/, fail: /Unable to resolve/ }] });
  assert.equal(broken.status, "failed");
  assert.ok(broken.seconds < 5, "stops at the failure instead of waiting out the timeout");
});

test("files and commands are conditions too, and all conditions must hold together", async t => {
  const dir = scratch(t);
  const file = path.join(dir, "shot.png");
  setTimeout(() => writeFileSync(file, "x"), 200);
  const result = await waitFor({ interval: 0.05, timeout: 10, conditions: [{ type: "file", file }, { type: "cmd", cmd: `node -e "process.exit(0)"` }] });
  assert.equal(result.status, "ready");
  assert.ok(result.seconds >= 0.15);
  const never = await waitFor({ interval: 0.05, timeout: 0.3, conditions: [{ type: "file", file }, { type: "cmd", cmd: `node -e "process.exit(3)"` }] });
  assert.equal(never.status, "timeout");
  assert.equal(never.states.length, 1);
  assert.match(never.states[0], /exited 3/);
});

test("a slow probe cannot turn a short timeout into a late success", async () => {
  const result = await waitFor({
    timeout: 0.15,
    conditions: [{ type: "cmd", cmd: 'node -e "setTimeout(() => {}, 2000)"' }],
  });
  assert.equal(result.status, "timeout");
  assert.ok(result.seconds < 1.5);
});

test("the command line reports in one line and exits 0, 1 or 2", async t => {
  const dir = scratch(t);
  const file = path.join(dir, "ready");
  writeFileSync(file, "");
  const ready = await cli(["--file", file]);
  assert.equal(ready.code, 0);
  assert.match(ready.stdout, /^ready in 0\.\ds: .*ready exists\n$/);

  const log = path.join(dir, "a.log");
  writeFileSync(log, "still starting\n");
  const late = await cli(["--log", log, "--match", "Bundled", "--from-start", "--timeout", "0.6", "--interval", "0.1"]);
  assert.equal(late.code, 1);
  assert.match(late.stdout, /^timed out after 0\.\ds: no line matching \/Bundled\//);
  assert.match(late.stdout, /last lines of .*a\.log:\n {2}still starting/);

  const bad = await cli(["--match", "x"]);
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /follow --log/);
});
