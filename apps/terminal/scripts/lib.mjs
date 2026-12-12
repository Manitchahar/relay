// Shared helpers for the Relay terminal build scripts. No network or install side effects here.
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const cacheDir = join(appDir, ".t3src");
export const pinFile = join(cacheDir, ".pin.json");

export function readManifest() {
  return JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
}

export function pin() {
  const { t3 } = readManifest();
  if (!t3 || !/^[0-9a-f]{40}$/.test(t3.commit ?? "")) throw new Error("package.json t3.commit must be a full 40-character SHA");
  return t3;
}

export function git(args, options = {}) {
  return execFileSync("git", args, {
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true, ...options,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_NOSYSTEM: "1", ...options.env },
  }).trim();
}

export function readPin() {
  try { return JSON.parse(readFileSync(pinFile, "utf8")); } catch { return undefined; }
}

export function log(message) {
  process.stderr.write(`[relay-build] ${message}\n`);
}
