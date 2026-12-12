import assert from "node:assert/strict";
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { promisify } from "node:util";
import {
  CommandId,
  OrchestrationV2Command,
  ThreadId,
  type ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import type { Host, Snapshot } from "../src/api.ts";
import { connect } from "../src/t3/index.ts";

const execFileAsync = promisify(execFile);

interface ResolvedCommand {
  readonly command: string;
  readonly prefixArgs: readonly string[];
}

function isFileSync(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function toDirectCommand(filePath: string): ResolvedCommand | undefined {
  if (!isFileSync(filePath)) return undefined;
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".cmd" || ext === ".bat" || ext === ".ps1") return undefined;
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    return { command: process.execPath, prefixArgs: [filePath] };
  }
  if (ext === ".exe" || (ext === "" && process.platform !== "win32")) {
    return { command: filePath, prefixArgs: [] };
  }
  return undefined;
}

function lookupOnPath(base: string): ResolvedCommand | undefined {
  const names = path.extname(base)
    ? [base]
    : process.platform === "win32"
      ? [`${base}.exe`, `${base}.mjs`, `${base}.js`, `${base}.cjs`]
      : [base, `${base}.mjs`, `${base}.js`, `${base}.cjs`];
  for (const rawEntry of (process.env.PATH ?? "").split(path.delimiter)) {
    const entry = rawEntry.trim().replace(/^"|"$/g, "");
    if (!entry || !path.isAbsolute(entry)) continue;
    for (const name of names) {
      const resolved = toDirectCommand(path.join(entry, name));
      if (resolved) return resolved;
    }
  }
  return undefined;
}

function resolveT3Command(): ResolvedCommand | undefined {
  const explicit = process.env.RELAY_T3_EXE?.trim();
  if (explicit) {
    return explicit.includes("/") || explicit.includes("\\") || path.isAbsolute(explicit)
      ? toDirectCommand(explicit)
      : lookupOnPath(explicit);
  }

  const cachedNames =
    process.platform === "win32"
      ? ["t3.exe", "t3.mjs", "t3.js", "t3.cjs"]
      : ["t3", "t3.mjs", "t3.js", "t3.cjs"];
  const cachedDir = path.join(os.homedir(), ".t3", "runtime", "versions", "0.1.15");
  for (const name of cachedNames) {
    const resolved = toDirectCommand(path.join(cachedDir, name));
    if (resolved) return resolved;
  }

  const cliHint = process.env.T3CODE_CLI_PATH?.trim();
  if (cliHint) {
    const resolved =
      cliHint.includes("/") || cliHint.includes("\\") || path.isAbsolute(cliHint)
        ? toDirectCommand(cliHint)
        : lookupOnPath(cliHint);
    if (resolved) return resolved;
  }

  const localBin = path.join(os.homedir(), ".t3", "bin", process.platform === "win32" ? "t3.exe" : "t3");
  const fromLocalBin = toDirectCommand(localBin);
  if (fromLocalBin) return fromLocalBin;

  return lookupOnPath("t3");
}

async function getFreeLoopbackPort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close(() => reject(new Error("Could not allocate loopback port")));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitFor<T>(fn: () => Promise<T | undefined> | T | undefined, timeoutMs = 15_000, label = "condition"): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await fn();
      if (value !== undefined) return value;
    } catch (err) {
      lastError = err;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${String(lastError)}` : ""}`);
}

const t3Cmd = resolveT3Command();

describe("C · T3 isolated no-prompt smoke", { skip: t3Cmd ? false : "directly spawnable t3 executable not found" }, () => {
  it("connects to an isolated disposable server, loads config/shell, supervises an empty thread, and cleans up", async () => {
    const bin = t3Cmd!;
    const tempHome = await mkdtemp(path.join(os.tmpdir(), "relay-c-smoke-home-"));
    const tempProj = await mkdtemp(path.join(os.tmpdir(), "relay-c-smoke-proj-"));
    const port = await getFreeLoopbackPort();
    const httpBaseUrl = `http://127.0.0.1:${port}`;
    const wsBaseUrl = `ws://127.0.0.1:${port}`;

    let child: ChildProcess | undefined;
    let hostClosed = false;

    const killChild = async () => {
      if (!child || child.killed || child.exitCode !== null) return;
      child.kill("SIGTERM");
      await Promise.race([
        new Promise<void>((resolve) => child!.once("exit", () => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 2000)),
      ]);
      if (child.exitCode === null) {
        child.kill("SIGKILL");
      }
    };

    try {
      child = spawn(
        bin.command,
        [
          ...bin.prefixArgs,
          "--host",
          "127.0.0.1",
          "--no-browser",
          "--auto-bootstrap-project-from-cwd",
          "--base-dir",
          tempHome,
          "--port",
          String(port),
        ],
        {
          cwd: tempProj,
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
          env: {
            ...process.env,
            DO_NOT_TRACK: "1",
            T3CODE_TELEMETRY_ENABLED: "false",
          },
        },
      );

      let stderr = "";
      child.stderr?.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      const initialDescriptor = await waitFor(
        async () => {
          if (child!.exitCode !== null) {
            throw new Error(`t3 exited early (${child!.exitCode}): ${stderr.slice(0, 400)}`);
          }
          const res = await fetch(`${httpBaseUrl}/.well-known/t3/environment`);
          if (!res.ok) return undefined;
          return (await res.json()) as ExecutionEnvironmentDescriptor;
        },
        15_000,
        "isolated server /.well-known/t3/environment",
      );

      assert.equal(initialDescriptor.orchestrationProtocolVersion, 2);

      const { stdout: tokenOut } = await execFileAsync(
        bin.command,
        [
          ...bin.prefixArgs,
          "auth",
          "session",
          "issue",
          "--base-dir",
          tempHome,
          "--label",
          "relay-smoke",
          "--ttl",
          "1h",
          "--token-only",
          "--scope",
          "orchestration:read",
          "--scope",
          "orchestration:operate",
        ],
        { windowsHide: true, encoding: "utf8" },
      );
      const token = tokenOut.trim();
      assert.ok(token.length > 0, "expected scoped auth token");

      const host: Host = {
        owned: true,
        async prepare() {
          const descRes = await fetch(`${httpBaseUrl}/.well-known/t3/environment`);
          if (!descRes.ok) throw new Error(`descriptor HTTP ${descRes.status}`);
          const descriptor = (await descRes.json()) as ExecutionEnvironmentDescriptor;

          const ticketRes = await fetch(`${httpBaseUrl}/api/auth/websocket-ticket/rpc`, {
            method: "POST",
            headers: { Authorization: `Bearer ${token}` },
          });
          if (!ticketRes.ok) throw new Error(`ticket HTTP ${ticketRes.status}`);
          const { ticket } = (await ticketRes.json()) as { ticket: string };
          return {
            descriptor,
            httpBaseUrl,
            socketUrl: `${wsBaseUrl}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticket)}`,
          };
        },
        async close() {
          hostClosed = true;
          await killChild();
        },
      };

      const engine = await connect(host, { startupTimeoutMs: 12_000 });
      try {
        const snapshots: Snapshot[] = [];
        const unsub = engine.subscribe((s) => snapshots.push(s));

        const latest = snapshots.at(-1);
        assert.equal(latest?.connection, "ready");
        assert.ok(latest?.config, "expected server config");
        assert.ok(latest?.shell && latest.shell.projects.length >= 1, "expected bootstrapped temp project");

        const projectId = latest.shell.projects[0]!.id;
        const provider = latest.config.providers.find((p) => p.enabled && p.models.length > 0);
        if (provider) {
          const threadId = ThreadId.make(crypto.randomUUID());
          const createCmd = Schema.decodeSync(OrchestrationV2Command)({
            commandId: CommandId.make(crypto.randomUUID()),
            type: "thread.create",
            threadId,
            projectId,
            title: "Smoke empty",
            modelSelection: {
              instanceId: provider.instanceId,
              model: provider.models[0]!.slug,
            },
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });
          await engine.dispatch(createCmd);

          engine.select(threadId);
          await waitFor(
            () => {
              const p = snapshots.at(-1)?.projection;
              return p?.thread.id === threadId ? p : undefined;
            },
            8000,
            "empty thread projection",
          );

          const proj = snapshots.at(-1)!.projection!;
          assert.equal(proj.thread.runtimeMode, "approval-required");
          assert.equal(proj.messages.length, 0);

          engine.select(null);
          assert.equal(snapshots.at(-1)?.projection, undefined);

          const deleteCmd = Schema.decodeSync(OrchestrationV2Command)({
            commandId: CommandId.make(crypto.randomUUID()),
            type: "thread.delete",
            threadId,
            onlyIfUnused: true,
          });
          await engine.dispatch(deleteCmd);

          await waitFor(
            () =>
              snapshots.at(-1)?.shell?.threads.every((t) => t.id !== threadId) ? true : undefined,
            8000,
            "thread removed from shell",
          );
        }

        unsub();
      } finally {
        await engine.close();
        assert.equal(hostClosed, false);
        await host.close();
      }
    } finally {
      await killChild();
      await rm(tempHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
      await rm(tempProj, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
    }
  });
});
