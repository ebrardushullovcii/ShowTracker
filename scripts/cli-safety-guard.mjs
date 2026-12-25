#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const RULES = [
  {
    code: "EAS_INTERACTIVE_CREDENTIALS",
    severity: "block",
    pattern: /\beas(?:-cli)?(?:@[\w.-]+)?["']?\s+credentials\b/,
    message: "`eas credentials` hangs waiting on interactive TTY Apple ID / Team ID / 'Press any key' prompts. Use non-interactive release tooling or Keychain-backed scripts instead.",
  },
  {
    code: "EAS_ENV_LIST_INVALID_FLAG",
    severity: "block",
    pattern: /\beas(?:-cli)?(?:@[\w.-]+)?["']?\s+env:list\b[^\n]*--non-interactive\b/,
    message: "`eas env:list` does not accept `--non-interactive` (fails with Nonexistent flag). Set `CI=1 EAS_NO_VCS=1` without `--non-interactive`.",
  },
  {
    code: "EXPO_START_FLAG_CONFLICT",
    severity: "block",
    pattern: /\bexpo\s+start\b[^\n]*(?:--offline[^\n]*(?:--localhost|--lan|--tunnel|--host)|(?:--localhost|--lan|--tunnel|--host)[^\n]*--offline)/,
    message: "`expo start` rejects combining `--offline` with `--localhost`/`--lan`/`--tunnel`/`--host`. Pass at most one.",
  },
  {
    code: "DIRECT_PUSH_MAIN",
    severity: "block",
    pattern: /\bgit\s+push\b[^\n;&|]*\s\+?(?:[^\s:]+:)?(?:refs\/heads\/)?main(?=\s|$|[;&|])/,
    message: "Never push directly to `main` (AGENTS.md). Push a feature/fix branch and open a PR.",
  },
  {
    code: "BARE_TSC_SKIPS_CONVEX",
    severity: "warn",
    pattern: /\btsc\b[^\n]*--noEmit\b/,
    unless: /convex\/tsconfig\.json/,
    message: "Bare `tsc --noEmit` skips `convex/tsconfig.json`. Run `npm run typecheck` (or `npm run check`) instead.",
  },
  {
    code: "MISSING_MAC_MEDIA_TOOL",
    severity: "warn",
    pattern: /(?:python3[^\n]*\bimport\s+(?:PIL|cv2|yaml)\b|\b(?:magick|convert|ffmpeg)\b)/,
    unless: /command\s+-v|which\s+/,
    message: "Host Mac often lacks Python PIL/cv2/PyYAML and ImageMagick/ffmpeg; prefer built-in `sips` / `node` or check availability first.",
  },
];

export function checkCommandSafety(command) {
  const cmd = String(command || "");
  const issues = [];
  for (const rule of RULES) {
    if (rule.pattern.test(cmd) && !(rule.unless && rule.unless.test(cmd))) {
      issues.push({ code: rule.code, severity: rule.severity, message: rule.message });
    }
  }
  const ok = !issues.some((i) => i.severity === "block");
  return { ok, issues };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const cmd = process.argv.slice(2).join(" ");
  const result = checkCommandSafety(cmd);
  if (result.issues.length === 0) {
    console.log("OK: no ShowTracker CLI traps detected.");
  } else {
    for (const issue of result.issues) {
      console.log(`[${issue.severity.toUpperCase()}] ${issue.code}: ${issue.message}`);
    }
    if (!result.ok) process.exitCode = 1;
  }
}
