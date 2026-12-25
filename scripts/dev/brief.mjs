#!/usr/bin/env node
// Read a big JSON result as a summary: how many rows, which fields, a few rows, only the rows asked for.
// A Convex query printed whole can be 130 KB; this prints about 1 KB and keeps the rest in a file.
//
//   node scripts/dev/brief.mjs --run shows:getLibrary '{"mediaType":"tv"}'      a function on the dev deployment
//   node scripts/dev/brief.mjs --find title=severance --pick title,status --run --prod --identity '{"subject":"…"}' shows:getLibrary '{}'
//   node scripts/dev/brief.mjs --data userShows --limit 50                      a table
//   some-command-that-prints-json | node scripts/dev/brief.mjs --count
//
// Options go before --run or --data; everything after is passed to `convex run` / `convex data` as typed.
//   --pick a,b.c     the fields to print for each row (default: every field that is not a list or an object)
//   --find key=text  only rows whose field contains the text, any case; --find text looks in the whole row. Repeatable.
//   --rows N         how many rows to print (default 5)
//   --at path        where the rows are, when the result is an object (default: its only list of objects)
//   --full           print the chosen rows whole
//   --count          print the first line only
//   --save FILE      also write the complete result to FILE, to read with jq without asking again
//
// Named functions can write data. To guarantee a read-only query, use
// `--run --inline-query 'await ctx.db.query("userShows").take(5)'`.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { text as readText } from "node:stream/consumers";
import { fileURLToPath, pathToFileURL } from "node:url";

const isObject = value => value !== null && typeof value === "object" && !Array.isArray(value);
const kind = value => (value === null ? "null" : Array.isArray(value) ? "list" : typeof value);
const kb = bytes => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);
const plural = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

function short(value, limit = 60) {
  if (typeof value === "string") return value.length > limit ? `${value.slice(0, limit)}…` : value;
  if (Array.isArray(value)) return `[${plural(value.length, "item")}]`;
  if (isObject(value)) return `{${plural(Object.keys(value).length, "field")}}`;
  return value;
}

export function get(value, dotted) {
  let current = value;
  for (const key of dotted.split(".")) {
    if (current === null || typeof current !== "object") return undefined;
    current = current[key];
  }
  return current;
}

/** JSON, JSON lines, or JSON after some log lines. Returns undefined when there is none. */
export function parseJson(text) {
  const attempt = candidate => {
    try {
      return { value: JSON.parse(candidate) };
    } catch {
      return null;
    }
  };
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  const whole = attempt(trimmed);
  if (whole) return whole.value;
  const lines = trimmed.split("\n").filter(line => line.trim());
  const each = lines.map(attempt);
  if (lines.length > 1 && each.every(Boolean)) return each.map(parsed => parsed.value);
  const start = trimmed.search(/^[[{]/m);
  return start > 0 ? attempt(trimmed.slice(start))?.value : undefined;
}

/** One phrase per field: its types, how often it is missing, and its values when there are few. */
export function fields(rows) {
  const seen = new Map();
  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      if (!seen.has(key)) seen.set(key, { present: 0, kinds: new Map(), values: new Map(), sizes: [] });
      const field = seen.get(key);
      field.present++;
      const type = kind(value);
      field.kinds.set(type, (field.kinds.get(type) ?? 0) + 1);
      if (type === "list") field.sizes.push(value.length);
      else if (type === "object") field.sizes.push(Object.keys(value).length);
      else if (field.values.size <= 4) {
        // Counted by the whole value: ids that only start alike are different values.
        const text = JSON.stringify(value);
        field.values.set(text, (field.values.get(text) ?? 0) + 1);
      }
    }
  }
  return [...seen].map(([key, field]) => {
    const parts = [...field.kinds].map(([type, count]) => {
      if (type === "list" || type === "object") {
        const low = Math.min(...field.sizes);
        const high = Math.max(...field.sizes);
        return `${type}(${low === high ? low : `${low}–${high}`})`;
      }
      return field.kinds.size > 1 ? `${type}×${count}` : type;
    });
    let text = `${key} ${parts.join("|")}`;
    const scalar = ![...field.kinds.keys()].some(type => type === "list" || type === "object");
    if (scalar && field.values.size <= 4 && field.present > field.values.size) {
      text = `${key} ${[...field.values].map(([value, count]) => `${short(value, 30)}×${count}`).join(" ")}`;
    }
    if (field.present < rows.length) text += ` (missing in ${rows.length - field.present})`;
    return text;
  });
}

/** Where the rows are: the result itself, the list at `at`, or the only list of objects in an object. */
export function locate(value, at) {
  if (at) {
    const rows = get(value, at);
    return Array.isArray(rows) ? { rows, at } : { error: `nothing to list at ${at}: it is ${kind(rows)}` };
  }
  if (Array.isArray(value)) return { rows: value, at: null };
  if (isObject(value)) {
    const lists = Object.entries(value).filter(([, item]) => Array.isArray(item) && item.some(isObject));
    if (lists.length === 1) return { rows: lists[0][1], at: lists[0][0] };
  }
  return { rows: null, at: null };
}

export function matches(row, finds) {
  return finds.every(find => {
    const cut = find.indexOf("=");
    const haystack = cut === -1 ? JSON.stringify(row) : get(row, find.slice(0, cut));
    const needle = (cut === -1 ? find : find.slice(cut + 1)).toLowerCase();
    if (haystack === undefined) return false;
    return (typeof haystack === "string" ? haystack : JSON.stringify(haystack)).toLowerCase().includes(needle);
  });
}

function project(row, pick, full) {
  if (full || !isObject(row)) return row;
  if (pick.length) return Object.fromEntries(pick.map(key => [key, short(get(row, key), 200)]));
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, short(value)]));
}

/** The summary, as lines. */
export function brief(value, { pick = [], find = [], rows: limit = 5, at = null, full = false, count = false, bytes = 0 } = {}) {
  const size = bytes ? `, ${kb(bytes)}` : "";
  const found = locate(value, at);
  if (found.error) return [found.error];
  if (!found.rows) {
    if (!isObject(value)) return [`${kind(value)}${size}: ${JSON.stringify(short(value, 400))}`];
    const lines = [`object with ${plural(Object.keys(value).length, "field")}${size}`];
    if (count) return lines;
    for (const [key, item] of Object.entries(value)) {
      const inner = isObject(item) ? `  ${Object.entries(item).slice(0, 8).map(([k, v]) => `${k}: ${JSON.stringify(short(v, 30))}`).join(", ")}` : "";
      lines.push(`  ${key}: ${JSON.stringify(short(item, 120))}${inner}`);
    }
    return lines;
  }

  const all = found.rows;
  const where = found.at ? ` at .${found.at}` : "";
  const lines = [`${plural(all.length, "row")}${where}${size}`];
  if (found.at && isObject(value)) {
    const rest = Object.entries(value).filter(([key]) => key !== found.at.split(".")[0]);
    if (rest.length) lines[0] += `; also ${rest.map(([key, item]) => `${key}: ${JSON.stringify(short(item, 30))}`).join(", ")}`;
  }
  const kept = find.length ? all.filter(row => matches(row, find)) : all;
  if (find.length) lines.push(`${kept.length} of ${all.length} match ${find.map(item => `"${item}"`).join(" and ")}`);
  if (count) return lines;
  const objects = kept.filter(isObject);
  if (objects.length) lines.push(`fields: ${fields(objects).join(" · ")}`);
  const shown = kept.slice(0, limit);
  if (shown.length) {
    lines.push(shown.length < kept.length ? `first ${shown.length} of ${kept.length}:` : `${kept.length === 1 ? "the row" : `all ${kept.length}`}:`);
    for (const row of shown) lines.push(JSON.stringify(project(row, pick, full)));
  }
  return lines;
}

function usage() {
  return readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 21).map(line => line.replace(/^\/\/ ?/, "")).join("\n");
}

export function parseArgs(argv) {
  const options = { pick: [], find: [], rows: 5, at: null, full: false, count: false, save: null, command: null };
  for (let index = 0; index < argv.length; index++) {
    const flag = argv[index];
    if (flag === "--run" || flag === "--data") {
      const rest = argv.slice(index + 1);
      if (!rest.length) throw new Error(`${flag} needs the arguments you would give \`convex ${flag.slice(2)}\``);
      if (flag === "--run" && rest.some(arg => arg === "--push" || arg === "--watch" || arg === "-w")) {
        throw new Error("brief runs once without pushing: use the Convex CLI for --push or --watch");
      }
      options.command = [flag.slice(2), ...rest, ...(flag === "--data" && !rest.includes("--format") ? ["--format", "jsonArray"] : [])];
      return options;
    }
    if (flag === "--full" || flag === "--count") options[flag.slice(2)] = true;
    else if (flag === "--help" || flag === "-h") options.help = true;
    else {
      const value = argv[++index];
      if (value === undefined) throw new Error(`${flag} needs a value`);
      if (flag === "--pick") options.pick.push(...value.split(",").filter(Boolean));
      else if (flag === "--find") options.find.push(value);
      else if (flag === "--rows") {
        options.rows = Number(value);
        if (!Number.isInteger(options.rows) || options.rows < 0) throw new Error("--rows needs a whole number");
      } else if (flag === "--at") options.at = value;
      else if (flag === "--save") options.save = value;
      else throw new Error(`unknown option ${flag} (options go before --run or --data)`);
    }
  }
  return options;
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`brief: ${error.message}`);
    return 2;
  }
  if (options.help || (!options.command && process.stdin.isTTY)) {
    console.log(usage());
    return options.help ? 0 : 2;
  }

  let text;
  let status = 0;
  if (options.command) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
    // The CLI's own entry file: `npx convex` takes half a second longer to start.
    const result = spawnSync(process.execPath, [path.join(root, "node_modules/convex/bin/main.js"), ...options.command], {
      // No stdin: a CLI that stops to ask a question would otherwise hang the call.
      cwd: root, encoding: "utf8", maxBuffer: 512 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"],
    });
    text = result.stdout ?? "";
    status = result.status ?? 1;
    const errors = (result.stderr ?? "").trim();
    if (errors && (status !== 0 || !text.trim())) console.error(errors.split("\n").slice(-20).join("\n"));
    if (result.error) console.error(`brief: ${result.error.message}`);
  } else text = await readText(process.stdin);

  if (options.save && text) writeFileSync(options.save, text);
  const value = parseJson(text);
  if (value === undefined) {
    const lines = text.trimEnd().split("\n");
    if (text.trim()) console.log(`not JSON (${plural(lines.length, "line")}, ${kb(Buffer.byteLength(text))}):\n${lines.slice(0, 30).join("\n")}${lines.length > 30 ? "\n…" : ""}`);
    return status || 1;
  }
  console.log(brief(value, { ...options, bytes: Buffer.byteLength(text) }).join("\n"));
  if (options.save) console.log(`complete result in ${options.save}`);
  return status;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
