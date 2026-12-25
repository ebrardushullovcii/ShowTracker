import { execFile } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import process from "node:process";
import { parseEnv, promisify } from "node:util";
import { fileURLToPath } from "node:url";

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PORTS = [8081, 8082, 8093, 19000, 19006];

function readPublicConvexUrl() {
  for (const name of [".env.local", ".env"]) {
    const file = path.join(root, name);
    if (!fs.existsSync(file)) continue;
    const text = fs.readFileSync(file, "utf8");
    const url = parseEnv(text).EXPO_PUBLIC_CONVEX_URL;
    if (url) return { source: name, url };
  }
  return {
    source: process.env.EXPO_PUBLIC_CONVEX_URL ? "env" : null,
    url: process.env.EXPO_PUBLIC_CONVEX_URL ?? null,
  };
}

async function getGitInfo() {
  try {
    const [{ stdout: branch }, { stdout: sha }, { stdout: status }] = await Promise.all([
      execFileAsync("git", ["branch", "--show-current"], { cwd: root }),
      execFileAsync("git", ["rev-parse", "--short", "HEAD"], { cwd: root }),
      execFileAsync("git", ["status", "--porcelain=v1"], { cwd: root }),
    ]);
    const lines = status.split(/\r?\n/).filter(Boolean);
    const untracked = lines.filter((l) => l.startsWith("??")).length;
    return {
      branch: branch.trim(),
      head: sha.trim(),
      dirty: lines.length - untracked,
      untracked,
    };
  } catch {
    return null;
  }
}

function probeTcpPort(port, timeoutMs = 150) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    let done = false;
    const finish = (open) => {
      if (done) return;
      done = true;
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function inspectPort(port) {
  const open = await probeTcpPort(port);
  if (!open) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 250);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/status`, { signal: controller.signal, redirect: "manual" });
    const isMetro = res.ok && (await res.text()).trim() === "packager-status:running";
    return { port, status: res.status, hint: isMetro ? "packager-status:running" : `HTTP ${res.status}` };
  } catch {
    return { port, status: null, hint: "tcp-open" };
  } finally {
    clearTimeout(timer);
  }
}

async function getBootedSimulators() {
  try {
    const { stdout } = await execFileAsync(
      "xcrun",
      ["simctl", "list", "devices", "booted", "-j"],
      { timeout: 3000 }
    );
    const parsed = JSON.parse(stdout);
    const booted = [];
    for (const [runtime, devices] of Object.entries(parsed.devices ?? {})) {
      for (const device of devices ?? []) {
        if (device.state === "Booted") {
          booted.push({
            name: device.name,
            udid: device.udid,
            runtime: runtime.replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, ""),
          });
        }
      }
    }
    return booted;
  } catch {
    return [];
  }
}

function checkBinariesAndCaches() {
  const binDir = path.join(root, "node_modules", ".bin");
  const bins = ["convex", "tsc", "eslint", "tsx", "expo"];
  const availableBins = bins.filter((name) =>
    fs.existsSync(path.join(binDir, process.platform === "win32" ? `${name}.cmd` : name))
  );
  return {
    node: process.version,
    bins: availableBins,
    caches: {
      eslint: fs.existsSync(path.join(root, ".expo", "cache", "eslint")),
      tscApp: fs.existsSync(path.join(root, "node_modules", ".cache", "tsc", "app.tsbuildinfo")),
      tscConvex: fs.existsSync(path.join(root, "node_modules", ".cache", "tsc", "convex.tsbuildinfo")),
    },
  };
}

export async function collectDevEnv({ includeSimulators = false } = {}) {
  const started = performance.now();
  const [git, portResults, simulators] = await Promise.all([
    getGitInfo(),
    Promise.all(PORTS.map(inspectPort)),
    includeSimulators ? getBootedSimulators() : Promise.resolve(null),
  ]);
  return {
    elapsedMs: Math.round(performance.now() - started),
    cwd: root,
    git,
    convex: readPublicConvexUrl(),
    listeners: portResults.filter(Boolean),
    tooling: checkBinariesAndCaches(),
    ...(includeSimulators ? { bootedSimulators: simulators } : {}),
  };
}

async function main() {
  const argv = new Set(process.argv.slice(2));
  const asJson = argv.has("--json");
  const includeSimulators = argv.has("--sim");
  const info = await collectDevEnv({ includeSimulators });

  if (asJson) {
    console.log(JSON.stringify(info, null, 2));
    return;
  }

  const g = info.git;
  console.log(
    `[dev-env] ${info.elapsedMs}ms | branch=${g?.branch ?? "?"}@${g?.head ?? "?"} (dirty=${g?.dirty ?? 0}, untracked=${g?.untracked ?? 0})`
  );
  console.log(
    `  convex: ${info.convex.url ?? "not configured"}${info.convex.source ? ` (${info.convex.source})` : ""}`
  );
  console.log(
    `  listeners: ${
      info.listeners.length > 0
        ? info.listeners.map((l) => `:${l.port} (${l.hint})`).join(", ")
        : "none on 8081/8082/8093/19000/19006"
    }`
  );
  console.log(
    `  tooling: node ${info.tooling.node}, bins=[${info.tooling.bins.join(",")}], caches(eslint=${info.tooling.caches.eslint}, tscApp=${info.tooling.caches.tscApp}, tscConvex=${info.tooling.caches.tscConvex})`
  );
  if (includeSimulators) {
    const sims = info.bootedSimulators ?? [];
    console.log(
      `  simulators: ${
        sims.length > 0 ? sims.map((s) => `${s.name} (${s.udid})`).join(", ") : "none booted"
      }`
    );
  }
}

const isEntrypoint =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((error) => {
    console.error("[dev-env] Fatal error:", error);
    process.exit(1);
  });
}
