#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const DEFAULT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Read Convex's own schema export locally. This includes spread auth tables and
// chained indexes without guessing which table a line of source belongs to.
export function schemaIndexes() {
  const output = execFileSync(process.execPath, [
    "--conditions=import", "--import", "tsx", "--input-type=module", "-e",
    'import schema from "./convex/schema.ts"; console.log((schema.default ?? schema).export());',
  ], { cwd: DEFAULT_ROOT, encoding: "utf8" });
  return Object.fromEntries(JSON.parse(output).tables.map(({ tableName, indexes }) => [
    tableName, Object.fromEntries(indexes.map(({ indexDescriptor, fields }) => [indexDescriptor, fields])),
  ]));
}

export function hasIndex(schemaMap, table, indexName) {
  return Boolean(schemaMap?.[table] && Object.prototype.hasOwnProperty.call(schemaMap[table], indexName));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const map = schemaIndexes();
  const [tableArg, indexArg] = process.argv.slice(2).filter((a) => !a.startsWith("--"));

  if (tableArg && indexArg) {
    if (!Object.hasOwn(map, tableArg)) {
      console.error(`Table "${tableArg}" not found in convex/schema.ts. Tables: ${Object.keys(map).join(", ")}`);
      process.exit(1);
    }
    if (!hasIndex(map, tableArg, indexArg)) {
      const valid = Object.keys(map[tableArg]);
      console.error(`Index "${tableArg}.${indexArg}" NOT FOUND. Valid indexes on ${tableArg}: ${valid.join(", ") || "(none)"}`);
      process.exit(1);
    }
    console.log(`OK: ${tableArg}.${indexArg} -> [${map[tableArg][indexArg].join(", ")}]`);
  } else if (tableArg) {
    if (!Object.hasOwn(map, tableArg)) {
      console.error(`Table "${tableArg}" not found in convex/schema.ts.`);
      process.exit(1);
    }
    console.log(`${tableArg}:`);
    for (const [name, fields] of Object.entries(map[tableArg])) {
      console.log(`  - ${name}(${fields.join(", ")})`);
    }
  } else {
    for (const [tbl, idxs] of Object.entries(map)) {
      const list = Object.entries(idxs).map(([n, f]) => `${n}(${f.join(",")})`).join(", ");
      console.log(`${tbl}: ${list || "(no custom indexes)"}`);
    }
  }
}
