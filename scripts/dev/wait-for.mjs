#!/usr/bin/env node
// Wait until something is ready, instead of `sleep 20` and hoping. Returns the moment it is.
//
//   node scripts/dev/wait-for.mjs --port 8081                         a server accepts connections
//   node scripts/dev/wait-for.mjs --url http://localhost:8081/status --text running
//   node scripts/dev/wait-for.mjs --log metro.log --match 'Bundled' --fail 'error|Unable to resolve'
//   node scripts/dev/wait-for.mjs --file artifacts/shot.png           a file exists
//   node scripts/dev/wait-for.mjs --gone-port 8081                    a server has stopped
//   node scripts/dev/wait-for.mjs --cmd '"$AD" snapshot -i | grep -q Watchlist' --interval 1
//
// Several conditions must all hold at once. --timeout is in seconds (default 60), --interval too
// (default 0.25). --log only looks at lines written after the wait began; --from-start reads the
// whole file. Exit 0 ready, 1 timed out, 2 a --fail pattern appeared or the arguments are wrong.

import { spawn } from "node:child_process";
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import net from "node:net";
import { fileURLToPath, pathToFileURL } from "node:url";

const clipLine = line => (line.length > 200 ? `${line.slice(0, 200)}…` : line);

export function parse(argv) {
  const options = { timeout: 60, interval: 0.25, conditions: [] };
  const last = type => {
    const condition = options.conditions.at(-1);
    if (condition?.type !== type) throw new Error(`${type === "log" ? "--match, --fail and --from-start follow --log" : "--text follows --url"}`);
    return condition;
  };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === "--from-start") {
      last("log").fromStart = true;
      continue;
    }
    const value = argv[++index];
    if (value === undefined) throw new Error(`${flag} needs a value`);
    if (flag === "--timeout" || flag === "--interval") {
      options[flag.slice(2)] = Number(value);
      if (!Number.isFinite(Number(value)) || Number(value) <= 0) throw new Error(`${flag} must be a positive number of seconds`);
    } else if (flag === "--port" || flag === "--gone-port") {
      if (!Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > 65535) throw new Error(`${flag} needs a port number`);
      options.conditions.push({ type: "port", port: Number(value), open: flag === "--port" });
    } else if (flag === "--url") options.conditions.push({ type: "url", url: value });
    else if (flag === "--text") last("url").text = value;
    else if (flag === "--log") options.conditions.push({ type: "log", file: value });
    else if (flag === "--match") last("log").match = new RegExp(value);
    else if (flag === "--fail") last("log").fail = new RegExp(value);
    else if (flag === "--file") options.conditions.push({ type: "file", file: value });
    else if (flag === "--cmd") options.conditions.push({ type: "cmd", cmd: value });
    else throw new Error(`unknown option ${flag}`);
  }
  if (!options.conditions.length) throw new Error("nothing to wait for");
  for (const condition of options.conditions) {
    if (condition.type === "log" && !condition.match) throw new Error(`--log ${condition.file} needs --match`);
  }
  return options;
}

function connects(port, host, budget) {
  return new Promise(resolve => {
    const socket = net.connect({ port, host });
    const done = ok => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(Math.min(500, budget), () => done(false));
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

function size(file) {
  try {
    return statSync(file).size;
  } catch {
    return 0;
  }
}

/** The text added to a file since `offset`. A file that shrank was replaced, so it is read from the top. */
export function added(file, offset) {
  let handle;
  try {
    handle = openSync(file, "r");
  } catch {
    return { text: "", offset: 0 };
  }
  try {
    const end = fstatSync(handle).size;
    const from = end < offset ? 0 : offset;
    const buffer = Buffer.alloc(end - from);
    readSync(handle, buffer, 0, buffer.length, from);
    return { text: buffer.toString("utf8"), offset: from };
  } finally {
    closeSync(handle);
  }
}

async function check(condition, budget) {
  if (condition.type === "port") {
    const open = (await Promise.all([connects(condition.port, "127.0.0.1", budget), connects(condition.port, "::1", budget)])).some(Boolean);
    return { ok: open === condition.open, state: `port ${condition.port} ${open ? "open" : "closed"}` };
  }
  if (condition.type === "url") {
    try {
      const response = await fetch(condition.url, { signal: AbortSignal.timeout(Math.min(3000, budget)) });
      const body = condition.text === undefined ? "" : await response.text();
      if (condition.text === undefined) await response.body?.cancel();
      if (!response.ok) return { ok: false, state: `${condition.url} answered ${response.status}` };
      if (condition.text !== undefined && !body.includes(condition.text)) return { ok: false, state: `${condition.url} answered without "${condition.text}"` };
      return { ok: true, state: `${condition.url} answered ${response.status}` };
    } catch (error) {
      return { ok: false, state: `${condition.url} did not answer (${error.cause?.code ?? error.name})` };
    }
  }
  if (condition.type === "file") {
    const exists = existsSync(condition.file);
    return { ok: exists, state: `${condition.file} ${exists ? "exists" : "missing"}` };
  }
  if (condition.type === "log") {
    const { text } = added(condition.file, condition.offset);
    // Only whole lines: the last one may still be being written.
    const lines = text.slice(0, text.lastIndexOf("\n") + 1).split("\n");
    const bad = condition.fail && lines.find(line => condition.fail.test(line));
    if (bad) return { ok: false, failed: true, state: `${condition.file} has a line matching /${condition.fail.source}/: ${clipLine(bad)}` };
    const hit = lines.find(line => condition.match.test(line));
    if (hit !== undefined) return { ok: true, state: `${condition.file}: ${clipLine(hit)}` };
    return { ok: false, state: `no line matching /${condition.match.source}/ in ${condition.file}` };
  }
  return new Promise(resolve => {
    const group = process.platform !== "win32";
    const child = spawn(condition.cmd, { shell: true, stdio: "ignore", detached: group });
    // Stop the probe and its shell pipeline together when the remaining wait expires.
    const timer = setTimeout(() => {
      if (group && child.pid) {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          if (error.code !== "ESRCH") child.kill("SIGKILL");
        }
      } else child.kill("SIGKILL");
    }, Math.min(30000, budget));
    child.once("close", () => clearTimeout(timer));
    child.on("error", () => resolve({ ok: false, state: `could not run: ${condition.cmd}` }));
    child.on("close", code => {
      if (code !== null) condition.lastExit = code;
      const previous = condition.lastExit == null ? "" : ` (last probe exited ${condition.lastExit})`;
      const detail = code === null ? `stopped before exit${previous}` : `exited ${code}`;
      resolve({ ok: code === 0, state: `\`${condition.cmd}\` ${detail}` });
    });
  });
}

/** Polls until every condition holds. Resolves { status: "ready" | "timeout" | "failed", seconds, states }. */
export async function waitFor({ conditions, timeout = 60, interval = 0.25 }) {
  const started = Date.now();
  for (const condition of conditions) {
    if (condition.type === "cmd") condition.lastExit = null;
    if (condition.type === "log") condition.offset = condition.fromStart ? 0 : size(condition.file);
  }
  for (;;) {
    const budget = Math.max(1, Math.ceil(timeout * 1000 - (Date.now() - started)));
    const results = await Promise.all(conditions.map(condition => check(condition, budget)));
    const seconds = (Date.now() - started) / 1000;
    const states = results.map(result => result.state);
    if (results.some(result => result.failed)) return { status: "failed", seconds, states: results.filter(result => result.failed).map(result => result.state) };
    if (results.every(result => result.ok)) return { status: "ready", seconds, states };
    if (seconds + interval >= timeout) return { status: "timeout", seconds, states: results.filter(result => !result.ok).map(result => result.state) };
    await new Promise(resolve => setTimeout(resolve, interval * 1000));
  }
}

async function main(argv) {
  if (!argv.length || argv.includes("--help") || argv.includes("-h")) {
    console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 14).map(line => line.replace(/^\/\/ ?/, "")).join("\n"));
    return argv.length ? 0 : 2;
  }
  let options;
  try {
    options = parse(argv);
  } catch (error) {
    console.error(`wait-for: ${error.message}`);
    return 2;
  }
  const result = await waitFor(options);
  const took = `${result.seconds.toFixed(1)}s`;
  if (result.status === "ready") {
    console.log(`ready in ${took}: ${result.states.join("; ")}`);
    return 0;
  }
  console.log(`${result.status === "failed" ? "failed" : "timed out"} after ${took}: ${result.states.join("; ")}`);
  for (const condition of options.conditions) {
    if (condition.type !== "log" || result.status === "failed") continue;
    const tail = added(condition.file, condition.offset).text.trimEnd().split("\n").slice(-5).filter(Boolean);
    if (tail.length) console.log(`last lines of ${condition.file}:\n${tail.map(line => `  ${clipLine(line)}`).join("\n")}`);
  }
  return result.status === "failed" ? 2 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
