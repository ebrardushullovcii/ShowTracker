#!/usr/bin/env node
// Where do agents wait? Reads the T3 Code history on this machine and adds up how long tool calls took.
//
//   node scripts/dev/tool-latency.mjs                         this project, all history
//   node scripts/dev/tool-latency.mjs --since 2026-12-01      from a date (--until for an end)
//   node scripts/dev/tool-latency.mjs --project "Other App"   another T3 project, by its title
//   node scripts/dev/tool-latency.mjs --top 25                include command text (may contain secrets)
//
// The history database is opened read-only and immutable: nothing is written, locked or copied.
// A command can count under several headings (`sleep 5; npx tsc` is both a sleep and a typecheck),
// so the headings do not add up to the total. Servers left running for over ten minutes are left out.

import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TOOL_TYPES = ["command_execution", "dynamic_tool", "web_search", "file_search", "file_change", "subagent"];
const SERVER = /expo start|convex dev|start:web|http\.server|\b(vite|next)( dev)?\b|eas(-cli)? credentials/;
const LOOP = /\b(while|until|for)\b[\s\S]*\bdo\b/;

export const HEADINGS = [
  ["sleep (any)", /\bsleep \d/],
  ["typecheck (tsc)", /\btsc\b|run (-s )?typecheck/],
  ["lint", /run (-s )?lint|expo lint|\beslint\b|\bbiome\b/],
  ["tests", /--test\b|\btest:[a-z]|\b(vitest|jest|pytest)\b|npm (run )?test\b/],
  ["changed-only check", /check:changed|dev\/check\.mjs/],
  ["device (agent-device, simctl, adb)", /agent-device|\$AD\b|simctl|\badb\b/],
  ["dev server start", /expo start|start:web|\b(vite|next) dev\b/],
  ["bundle or export", /expo export|export:embed|jsbundle/],
  ["native build (xcodebuild, pods, gradle)", /xcodebuild|pod install|gradlew/],
  ["EAS", /\beas(-cli)?\b/],
  ["Convex read (run, data, env, logs)", /convex (run|data|env|logs)|dev\/brief\.mjs/],
  ["Convex deploy or dev", /convex (deploy|dev)\b/],
  ["CI watch (gh run watch, pr checks)", /gh run watch|gh pr checks/],
  ["browser scripts (Playwright)", /playwright|ui[:-]inspect|chromium/],
  ["npx (any)", /\bnpx\b/],
  ["npm run (any)", /\bnpm run\b/],
  ["install", /\b(npm (ci|install|i)|pnpm install|bun install|yarn install)\b/],
  ["git network (push, fetch, pull)", /git (push|fetch|pull)/],
  ["ssh", /\bssh\b/],
  ["curl", /\bcurl\b/],
  // Only where the search is the command, not `… | grep` at the end of something else.
  ["search (rg, grep -r, find)", /(^|;|&&|\|\||\n)\s*(rg |grep -[a-zA-Z]*r|git grep |find |fd )/],
];

export function percentile(values, fraction) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))];
}

const minutes = seconds => `${(seconds / 60).toFixed(1)}m`;
const secs = seconds => `${seconds < 10 ? seconds.toFixed(2) : seconds.toFixed(1)}s`;

function row(name, durations) {
  const total = durations.reduce((sum, value) => sum + value, 0);
  return `${name.slice(0, 40).padEnd(40)} ${String(durations.length).padStart(5)} ${minutes(total).padStart(9)} ${secs(percentile(durations, 0.5)).padStart(8)} ${secs(percentile(durations, 0.9)).padStart(8)} ${secs(percentile(durations, 0.99)).padStart(9)} ${secs(Math.max(...durations)).padStart(9)}`;
}

const header = name => `${name.padEnd(40)} ${"calls".padStart(5)} ${"total".padStart(9)} ${"p50".padStart(8)} ${"p90".padStart(8)} ${"p99".padStart(9)} ${"max".padStart(9)}`;

function table(title, groups, limit = 14) {
  const sorted = [...groups].sort((a, b) => b[1].reduce((s, v) => s + v, 0) - a[1].reduce((s, v) => s + v, 0)).slice(0, limit);
  return [header(title), ...sorted.map(([name, durations]) => row(name, durations))];
}

/** The fixed waits in a command: seconds slept outside a loop, counting only sleeps of 3 s or more. */
export function fixedSleep(command) {
  if (LOOP.test(command)) return 0;
  return [...command.matchAll(/\bsleep (\d+(?:\.\d+)?)/g)].map(match => Number(match[1])).filter(value => value >= 3).reduce((sum, value) => sum + value, 0);
}

const clean = command => command.replace(/^\/bin\/(zsh|bash|sh) -lc ['"]?/, "").replace(/\s+/g, " ");

/** The report, as lines, from rows of { type, status, start, end, tool, input, outlen }. */
export function report(items, { top = 0 } = {}) {
  const timed = items
    .map(item => ({ ...item, seconds: (Date.parse(item.end) - Date.parse(item.start)) / 1000 }))
    .filter(item => Number.isFinite(item.seconds) && item.seconds >= 0);
  if (!timed.length) return ["no timed tool calls found"];
  const lines = [];
  const all = timed.reduce((sum, item) => sum + item.seconds, 0);
  const starts = timed.map(item => item.start).sort();
  lines.push(`${timed.length} tool calls, ${(all / 3600).toFixed(1)} h of tool time, ${starts[0].slice(0, 10)} to ${starts.at(-1).slice(0, 10)}`, "");

  const byTool = new Map();
  for (const item of timed) {
    const name = item.type === "command_execution" ? "shell command" : item.type === "dynamic_tool" ? `tool: ${item.tool ?? "?"}` : item.type.replace("_", " ");
    if (!byTool.has(name)) byTool.set(name, []);
    byTool.get(name).push(item.seconds);
  }
  lines.push(...table("BY TOOL", byTool), "");

  const commands = timed.filter(item => item.type === "command_execution").map(item => ({ ...item, input: clean(item.input ?? "") }));
  const servers = commands.filter(item => item.seconds > 600 && SERVER.test(item.input));
  const waited = commands.filter(item => !servers.includes(item));
  const waitedTotal = waited.reduce((sum, item) => sum + item.seconds, 0);
  lines.push(`${waited.length} shell commands waited on, ${(waitedTotal / 3600).toFixed(1)} h (${servers.length} long-running servers left out, ${(servers.reduce((s, i) => s + i.seconds, 0) / 3600).toFixed(1)} h)`);
  const byHeading = new Map();
  for (const item of waited) {
    for (const [name, pattern] of HEADINGS) {
      if (!pattern.test(item.input)) continue;
      if (!byHeading.has(name)) byHeading.set(name, []);
      byHeading.get(name).push(item.seconds);
    }
  }
  lines.push(...table("SHELL COMMANDS THAT RUN…", byHeading, 22), "");

  const buckets = [["under 1 s", 1], ["1–5 s", 5], ["5–30 s", 30], ["30 s–2 min", 120], ["2–10 min", 600], ["over 10 min", Infinity]];
  lines.push("HOW LONG ONE COMMAND TAKES");
  let floor = 0;
  for (const [name, ceiling] of buckets) {
    const inside = waited.filter(item => item.seconds >= floor && item.seconds < ceiling);
    lines.push(`  ${name.padEnd(12)} ${String(inside.length).padStart(5)} commands ${minutes(inside.reduce((s, i) => s + i.seconds, 0)).padStart(9)}`);
    floor = ceiling;
  }
  const sleeping = waited.map(item => Math.min(fixedSleep(item.input), item.seconds)).filter(Boolean);
  const loops = waited.filter(item => /\bsleep \d/.test(item.input) && LOOP.test(item.input));
  const lost = waited.filter(item => ["failed", "interrupted", "cancelled"].includes(item.status));
  lines.push(
    "",
    "WAITING",
    `  fixed sleeps of 3 s or more: ${sleeping.length} commands, ${minutes(sleeping.reduce((s, v) => s + v, 0))} asleep`,
    `  polling loops written by hand: ${loops.length} commands, ${minutes(loops.reduce((s, i) => s + i.seconds, 0))}`,
    `  failed, interrupted or cancelled: ${lost.length} commands, ${minutes(lost.reduce((s, i) => s + i.seconds, 0))}`,
    "",
  );

  const printed = waited.reduce((sum, item) => sum + (item.outlen ?? 0), 0);
  const outputBy = new Map();
  for (const item of waited) {
    for (const [name, pattern] of HEADINGS) {
      if (pattern.test(item.input)) outputBy.set(name, (outputBy.get(name) ?? 0) + (item.outlen ?? 0));
    }
  }
  lines.push(`OUTPUT PRINTED INTO THE CONVERSATION: ${(printed / 1e6).toFixed(1)} MB, median ${percentile(waited.map(item => item.outlen ?? 0), 0.5)} characters a command`);
  for (const [name, size] of [...outputBy].sort((a, b) => b[1] - a[1]).slice(0, 6)) lines.push(`  ${name.padEnd(40)} ${(size / 1e3).toFixed(0).padStart(7)} KB`);
  if (!top) return lines;
  lines.push("", `SLOWEST ${top} COMMANDS`);
  for (const item of [...waited].sort((a, b) => b.seconds - a.seconds).slice(0, top)) {
    lines.push(`  ${secs(item.seconds).padStart(8)} ${item.status.slice(0, 4)}  ${item.input.slice(0, 110)}`);
  }
  return lines;
}

export async function load(dbPath, project, since, until) {
  const { DatabaseSync } = await import("node:sqlite");
  // mode=ro and immutable=1: SQLite takes no lock and writes no journal, so a running T3 Code is not disturbed.
  const db = new DatabaseSync(`${pathToFileURL(dbPath).href}?mode=ro&immutable=1`, { readOnly: true });
  try {
    const projects = db.prepare("select project_id from projection_projects where lower(title) = lower(?)").all(project);
    if (!projects.length) {
      const titles = db.prepare("select title from projection_projects where deleted_at is null order by title").all().map(found => found.title);
      throw new Error(`no T3 project titled "${project}". Projects: ${titles.join(", ")}`);
    }
    const marks = projects.map(() => "?").join(",");
    const threads = db.prepare(`select count(*) as count from orchestration_v2_projection_threads where project_id in (${marks})`).get(...projects.map(found => found.project_id)).count;
    const items = db.prepare(`
      select i.type as type, i.status as status,
        json_extract(i.payload_json, '$.startedAt') as start, json_extract(i.payload_json, '$.completedAt') as end,
        json_extract(i.payload_json, '$.toolName') as tool,
        case when i.type = 'command_execution' then substr(json_extract(i.payload_json, '$.input'), 1, 4000) end as input,
        length(json_extract(i.payload_json, '$.output')) as outlen
      from orchestration_v2_projection_turn_items i
      join orchestration_v2_projection_threads t on t.thread_id = i.thread_id
      where t.project_id in (${marks}) and i.type in (${TOOL_TYPES.map(() => "?").join(",")})
        and json_extract(i.payload_json, '$.startedAt') >= ? and json_extract(i.payload_json, '$.startedAt') < ?
    `).all(...projects.map(found => found.project_id), ...TOOL_TYPES, since ?? "", until ?? "9999");
    return { threads, items: items.filter(item => item.start && item.end) };
  } finally {
    db.close();
  }
}

async function main(argv) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const options = { project: null, since: null, until: null, top: 0, db: path.join(os.homedir(), ".t3/userdata/statev2.sqlite") };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === "--help" || flag === "-h") {
      console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 11).map(line => line.replace(/^\/\/ ?/, "")).join("\n"));
      return 0;
    }
    if (!["--project", "--since", "--until", "--top", "--db"].includes(flag) || argv[index + 1] === undefined) {
      console.error(`tool-latency: unknown or incomplete option ${flag}`);
      return 2;
    }
    options[flag.slice(2)] = flag === "--top" ? Number(argv[++index]) : argv[++index];
  }
  if (!Number.isSafeInteger(options.top) || options.top < 0) {
    console.error("tool-latency: --top needs a non-negative integer");
    return 2;
  }
  options.project ??= JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).name;
  if (!existsSync(options.db)) {
    console.error(`tool-latency: no T3 Code history at ${options.db}`);
    return 1;
  }
  try {
    const { threads, items } = await load(options.db, options.project, options.since, options.until);
    const span = [options.since && `since ${options.since}`, options.until && `before ${options.until}`].filter(Boolean).join(", ");
    console.log(`${options.project}: ${threads} threads${span ? ` (tool calls ${span})` : ""}`);
    console.log(report(items, options).join("\n"));
    return 0;
  } catch (error) {
    console.error(`tool-latency: ${error.message}`);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
