import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import type { Invocation, ProcessResult } from "./adapters/types.js";

export type SpawnAgent = (
  inv: Invocation,
  opts: { timeoutMs: number; stdoutFile: string; stderrFile: string },
) => Promise<ProcessResult>;

/** 時間切れで SIGTERM を送ってから、SIGKILL を送るまでの猶予 */
const KILL_GRACE_MS = 10_000;

/**
 * エージェントを起動し、出力をファイルに書きながら終わるのを待つ。
 * エージェントは子プロセス（MCP サーバーなど）を起動するので、プロセスグループごと止める。
 */
export const spawnAgent: SpawnAgent = async (inv, opts) => {
  const out = await fs.open(opts.stdoutFile, "w", 0o600);
  const err = await fs.open(opts.stderrFile, "w", 0o600);
  try {
    const result = await new Promise<{ exitCode: number | null; signal: string | null; timedOut: boolean }>(
      (resolve, reject) => {
        const child = spawn(inv.command, inv.args, {
          cwd: inv.cwd,
          env: { ...process.env, ...inv.env },
          stdio: ["ignore", out.fd, err.fd],
          detached: true,
        });
        let timedOut = false;
        const killGroup = (sig: NodeJS.Signals) => {
          if (child.pid === undefined) return;
          try {
            process.kill(-child.pid, sig);
          } catch {
            // もう終わっている
          }
        };
        const timer = setTimeout(() => {
          timedOut = true;
          killGroup("SIGTERM");
          setTimeout(() => killGroup("SIGKILL"), KILL_GRACE_MS).unref();
        }, opts.timeoutMs);
        child.on("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on("exit", (code, signal) => {
          clearTimeout(timer);
          resolve({ exitCode: code, signal, timedOut });
        });
      },
    );
    return {
      ...result,
      stdout: await fs.readFile(opts.stdoutFile, "utf8"),
      stderr: await fs.readFile(opts.stderrFile, "utf8"),
    };
  } finally {
    await out.close();
    await err.close();
  }
};
