#!/usr/bin/env node
// Installed apps, widget extensions and background jobs call Convex by name. Use the
// project's compiler to follow validator aliases, imported helpers and inferred returns.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isTestFile, walk } from "./repo-graph.mjs";

export const CONTRACT_FILE = "scripts/guardrails/convex-public-api.json";
const SDK_ACTIONS = new Set(["auth.signIn", "auth.signOut"]);
const byName = ([a], [b]) => a < b ? -1 : a > b ? 1 : 0;

export function readPreviousContract(root) {
  const git = (...args) => spawnSync("git", args, { cwd: root, encoding: "utf8" });
  const shared = git("merge-base", "HEAD", "origin/main");
  // A shared commit predating the manifest has no callers to preserve. Never
  // fall through to a newer main tip just because that file didn't exist yet.
  const refs = shared.status === 0 ? [shared.stdout.trim()] : ["origin/main", "main"];
  for (const ref of refs) {
    const shown = git("show", `${ref}:${CONTRACT_FILE}`);
    if (shown.status === 0) return JSON.parse(shown.stdout);
  }
  return null; // Source archive or first introduction of the manifest.
}

export function readPublicEndpoints(root) {
  const ts = createRequire(import.meta.url)("typescript");
  const config = ts.getParsedCommandLineOfConfigFile(join(root, "convex/tsconfig.json"), {}, ts.sys);
  const program = ts.createProgram(config.fileNames, config.options);
  const checker = program.getTypeChecker();
  const endpoints = new Map();

  // Expand named types too. A textual snapshot of "HomeFeedProjectionItem[]" misses
  // changes inside the item, and TypeScript's default printer truncates long types.
  function shape(type, depth = 0) {
    if (!type || depth > 32) throw new Error("Unresolved or recursive Convex type");
    const nested = t => shape(t, depth + 1);
    if (type.flags & ts.TypeFlags.Boolean) return "boolean";
    if (type.isUnion()) {
      const choices = type.types.map(nested);
      const unique = [...new Set(choices.map(t => JSON.stringify(t)))].sort().map(t => JSON.parse(t));
      return unique.length === 1 ? unique[0] : { $union: unique };
    }
    if (checker.isArrayType(type)) return [nested(checker.getTypeArguments(type)[0])];
    if (checker.isTupleType(type)) return { $tuple: checker.getTypeArguments(type).map(nested) };
    if (type.getProperty("__tableName")) return `Id<${checker.typeToString(checker.getTypeOfSymbol(type.getProperty("__tableName")))}>`;
    if (type.flags & ts.TypeFlags.Object || type.isIntersection()) {
      const fields = type.getProperties().map(field => [
        field.name + (field.flags & ts.SymbolFlags.Optional ? "?" : ""),
        nested(checker.getTypeOfSymbol(field)),
      ]);
      for (const info of checker.getIndexInfosOfType(type)) fields.push([`[${checker.typeToString(info.keyType)}]`, nested(info.type)]);
      return Object.fromEntries(fields.sort(byName));
    }
    return checker.typeToString(type, undefined, ts.TypeFormatFlags.NoTruncation);
  }

  for (const file of config.fileNames) {
    if (isTestFile(file)) continue;
    const source = program.getSourceFile(file);
    const module = checker.getSymbolAtLocation(source);
    if (!module) continue;
    const path = relative(join(root, "convex"), file).split(sep).join("/").replace(/\.[jt]s$/, "");
    for (const fn of checker.getExportsOfModule(module)) {
      const type = checker.getTypeOfSymbol(fn);
      if (!type.getProperty("isConvexFunction") || !type.getProperty("isPublic")) continue;
      const name = `${path}.${fn.name}`;
      const kind = ["Query", "Mutation", "Action"].find(k => type.getProperty("is" + k));
      // Convex Registered{Query,Mutation,Action}<Visibility, Args, Returns>
      const [, args, returns] = type.aliasTypeArguments ?? [];
      if (!kind || !args || !returns) throw new Error(`Cannot read Convex signature for ${name}`);
      endpoints.set(name, { kind: kind.toLowerCase(), args: shape(args), returns: shape(checker.getAwaitedType(returns)) });
    }
  }
  return endpoints;
}

export function readContract(root) {
  return JSON.parse(readFileSync(join(root, CONTRACT_FILE), "utf8"));
}

// Convex rejects unknown arguments, even optional ones sent by an older client.
// Allow additive fields in results and new optional arguments. Review other shape
// changes explicitly, including changes within arrays, records and union branches.
function firstBreak(before, now, path, input) {
  if (before === now) return;
  if (!before || !now || typeof before !== "object" || typeof now !== "object"
      || Array.isArray(before) !== Array.isArray(now)) return path;
  if (before.$union || now.$union) {
    if (!before.$union || !now.$union || before.$union.length !== now.$union.length) return path;
    for (const [index, choice] of before.$union.entries()) {
      const issue = firstBreak(choice, now.$union[index], path, input);
      if (issue) return issue;
    }
    return;
  }
  for (const [key, value] of Object.entries(before)) {
    const field = Array.isArray(before) ? path + "[]" : path + "." + key;
    let current = now[key];
    if (input && !Object.hasOwn(now, key) && Object.hasOwn(now, key + "?")) {
      // A formerly required argument may now be omitted. TypeScript adds
      // undefined to an optional property even though Convex omits the key.
      current = now[key + "?"];
      if (current.$union) {
        const defined = current.$union.filter(member => member !== "undefined");
        current = defined.length === 1 ? defined[0] : { $union: defined };
      }
    }
    const issue = firstBreak(value, current, field, input);
    if (issue) return issue;
  }
  if (input) {
    for (const key of Object.keys(now)) {
      if (!Object.hasOwn(before, key) && !key.endsWith("?")) return path + "." + key + " is newly required";
    }
  }
}

export function compareWithContract(contract, endpoints) {
  const breaking = [], stale = [];
  const recorded = { ...contract.endpoints, ...contract.sdk };
  for (const [name, entry] of Object.entries(recorded)) {
    const current = endpoints.get(name);
    const problem = !current ? "was removed or renamed" : current.kind !== entry.kind ? "changed kind"
      : firstBreak(entry.args, current.args, "args", true) ?? firstBreak(entry.returns, current.returns, "returns", false);
    if (problem) breaking.push(`${name}: ${problem}. Known callers: ${entry.calledBy.join(", ") || "unknown"}`);
    else if (JSON.stringify([entry.args, entry.returns]) !== JSON.stringify([current.args, current.returns])) stale.push(name);
  }
  for (const name of endpoints.keys()) if (!Object.hasOwn(recorded, name)) stale.push(name);
  return { breaking, stale };
}

function callers(root, endpoints) {
  const version = JSON.parse(readFileSync(join(root, "app.json"), "utf8")).expo.version;
  const found = new Map([...endpoints.keys()].map(name => [name, new Set()]));
  for (const dir of ["app", "components", "hooks", "lib", "constants", "modules", "scripts", "targets"]) {
    const external = dir === "scripts" || dir === "targets";
    const pattern = external ? /["'`](\w+):(\w+)["'`]/g : /\bapi\.(\w+)\.(\w+)/g;
    for (const file of walk(root, dir, external ? [".swift", ".mjs"] : [".ts", ".tsx"])) {
      if (isTestFile(file) || /^scripts\/(guardrails|agent-evals|dev)\//.test(file)) continue;
      for (const [, module, fn] of readFileSync(join(root, file), "utf8").matchAll(pattern)) {
        found.get(module + "." + fn)?.add(external ? file : "app " + version);
      }
    }
  }
  return found;
}

export function updateContract(root, contract, endpoints) {
  const { breaking } = compareWithContract(contract, endpoints);
  if (breaking.length) throw new Error("Refusing to overwrite incompatible signatures:\n" + breaking.join("\n"));
  const next = { endpoints: {}, sdk: {} };
  const known = callers(root, endpoints);
  for (const [name, signature] of [...endpoints].sort(byName)) {
    const group = SDK_ACTIONS.has(name) ? "sdk" : "endpoints";
    const calledBy = new Set(contract[group][name]?.calledBy ?? []);
    for (const caller of known.get(name)) {
      if (caller.startsWith("app ") && [...calledBy].some(c => c.endsWith("-" + caller.slice(4)))) continue;
      calledBy.add(caller);
    }
    next[group][name] = { kind: signature.kind, calledBy: [...calledBy], args: signature.args, returns: signature.returns };
  }
  return next;
}

// One line per argument/result shape so changes stay local to an endpoint in diffs.
export function formatContract(contract) {
  const group = entries => Object.entries(entries).map(([name, e]) => [
    `    ${JSON.stringify(name)}: {`,
    `      "kind": "${e.kind}", "calledBy": ${JSON.stringify(e.calledBy)},`,
    `      "args": ${JSON.stringify(e.args)},`,
    `      "returns": ${JSON.stringify(e.returns)}`,
    "    }",
  ].join("\n")).join(",\n");
  return `{\n  "endpoints": {\n${group(contract.endpoints)}\n  },\n  "sdk": {\n${group(contract.sdk)}\n  }\n}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
  const contract = readContract(root);
  const endpoints = readPublicEndpoints(root);
  const { breaking, stale } = compareWithContract(contract, endpoints);
  if (breaking.length) {
    console.error("Incompatible Convex API. Preserve installed callers.\n" + breaking.join("\n"));
    process.exitCode = 1;
  } else if (process.argv.includes("--update")) {
    writeFileSync(join(root, CONTRACT_FILE), formatContract(updateContract(root, contract, endpoints)));
    console.log("Updated " + CONTRACT_FILE);
  } else if (stale.length) {
    console.error("Run npm run convex:api -- --update to record additions: " + stale.join(", "));
    process.exitCode = 1;
  } else {
    console.log(`${Object.keys(contract.endpoints).length} ShowTracker endpoints and ${Object.keys(contract.sdk).length} SDK actions match the caller contract.`);
  }
}
