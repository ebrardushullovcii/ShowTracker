import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function walk(dir, exts, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === "_generated" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, exts, out);
    else if (exts.includes(extname(full))) out.push(full);
  }
  return out;
}

function collectConvexReachableFiles() {
  const queue = walk(join(root, "convex"), [".ts", ".tsx"]);
  const seen = new Set(queue);
  const importRe = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']([^"']+)["']/g;

  while (queue.length) {
    const file = queue.pop();
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(importRe)) {
      const spec = match[1];
      if (!spec.startsWith(".")) continue;
      const base = resolve(dirname(file), spec);
      for (const cand of [base, `${base}.ts`, `${base}.tsx`, join(base, "index.ts")]) {
        if (existsSync(cand) && statSync(cand).isFile() && !seen.has(cand)) {
          seen.add(cand);
          queue.push(cand);
          break;
        }
      }
    }
  }
  return [...seen];
}

test("Convex and all lib modules reachable from Convex use relative imports (never @/)", () => {
  const files = collectConvexReachableFiles();
  assert.ok(files.length > 0, "Expected Convex source files");
  const bad = [];
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    if (/(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["']@\//.test(text)) {
      bad.push(file.slice(root.length + 1));
    }
  }
  assert.deepEqual(bad, [], `Convex-bundled files must not use @/ alias: ${bad.join(", ")}`);
});

test("App screens and components use react-native Image (never expo-image) and never call provider APIs directly", () => {
  const uiFiles = [
    ...walk(join(root, "app"), [".ts", ".tsx"]),
    ...walk(join(root, "components"), [".ts", ".tsx"]),
  ];
  const badImage = [];
  const badProvider = [];
  const providerHostRe = /https?:\/\/(?:api\.themoviedb\.org|graphql\.anilist\.co|api\.tvmaze\.com|api\.jikan\.moe)/i;

  for (const file of uiFiles) {
    const rel = file.slice(root.length + 1);
    const text = readFileSync(file, "utf8");
    if (/from\s+["']expo-image["']|require\(["']expo-image["']\)/.test(text)) badImage.push(rel);
    if (providerHostRe.test(text)) badProvider.push(rel);
  }
  assert.deepEqual(badImage, [], `Use react-native Image instead of expo-image: ${badImage.join(", ")}`);
  assert.deepEqual(badProvider, [], `Keep provider API calls behind lib/api/* or Convex actions: ${badProvider.join(", ")}`);
});

test("Card grids redraw a card that only changes position", () => {
  // FlashList keeps what a stable renderItem drew until the item or extraData changes. Spacing and
  // rank badges come from the index, so without extraData they go stale after a search, filter or tab switch.
  const stale = [];
  for (const file of [...walk(join(root, "app"), [".tsx"]), ...walk(join(root, "components"), [".tsx"])]) {
    const text = readFileSync(file, "utf8").replaceAll("\r\n", "\n");
    if (!/getPosterGridCellStyle\(index\b/.test(text)) continue;
    for (const [list] of text.matchAll(/^( *)<FlashList\b[\s\S]*?^\1\/>/gm)) {
      if (/\brenderItem=\{\w+\}/.test(list) && !/\bextraData=/.test(list)) stale.push(file.slice(root.length + 1));
    }
  }
  assert.deepEqual(stale, [], `Pass the list's data as extraData: ${stale.join(", ")}`);
});

test("Exported public Convex queries, mutations, and actions declare explicit args validators", () => {
  const convexFiles = walk(join(root, "convex"), [".ts"]).filter((f) => !f.endsWith(".test.ts"));
  const missingArgs = [];
  const exportFnRe = /export\s+const\s+(\w+)\s*=\s*(query|mutation|action)\(\s*\{([\s\S]*?)handler\s*:/g;
  for (const file of convexFiles) {
    const rel = file.slice(root.length + 1);
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(exportFnRe)) {
      const [, name, kind, beforeHandler] = match;
      if (!/\bargs\s*:/.test(beforeHandler)) {
        missingArgs.push(`${rel}:${name} (${kind})`);
      }
    }
  }
  assert.deepEqual(missingArgs, [], `Public Convex endpoints must declare args: ${missingArgs.join(", ")}`);
});

test("Project does not reintroduce removed project skill packs or skill lockfiles (ADR-0061)", () => {
  for (const forbidden of [".claude/skills", ".codex/skills", ".cursor/rules", ".agents/skills", "skills-lock.json"]) {
    assert.equal(existsSync(join(root, forbidden)), false, `Forbidden guidance artifact present: ${forbidden}`);
  }
});

test("the iPhone tab bar can still be hidden: expo-router draws it with the module metro.config.js swaps in", async () => {
  const file = fileURLToPath(new URL("../node_modules/expo-router/build/native-tabs/NativeBottomTabs/NativeTabsView.js", import.meta.url));
  const source = readFileSync(file, "utf8");
  assert.match(source, /require\("react-native-screens"\)/);
  assert.match(source, /<react_native_screens_1\.BottomTabs[\s>]|react_native_screens_1\.BottomTabs,/);
  const { default: metro } = await import("../metro.config.js");
  const asked = (originModulePath, platform) =>
    metro.resolver.resolveRequest({ originModulePath, resolveRequest: (_context, name) => ({ type: "sourceFile", filePath: name }) }, "react-native-screens", platform).filePath;
  assert.match(asked(file, "ios"), /screens-for-tabs$/);
  assert.equal(asked(file, "android"), "react-native-screens");
  assert.equal(asked(fileURLToPath(new URL("../components/Notice.tsx", import.meta.url)), "ios"), "react-native-screens");
});
