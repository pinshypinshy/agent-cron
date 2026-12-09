import fs from "node:fs/promises";
import path from "node:path";
import type { AdapterRegistry } from "./adapters/index.js";
import type { ProcessResult, RunOutcome } from "./adapters/types.js";
import { writeFileAtomic } from "./fsutil.js";
import { isOnceHandled, loadConfig, loadJob, readJobState, writeJobState, type LoadedJob } from "./jobs.js";
import { acquireLock } from "./lock.js";
import { buildNotification, sendNotification } from "./notify.js";
import type { Paths } from "./paths.js";
import { checkDue } from "./schedule.js";
import { RunRecord, type AppConfig, type RunStatus } from "./schema.js";
import type { SpawnAgent } from "./spawn.js";
import { toFileSafeStamp, toIsoWithOffset } from "./time.js";

export interface RunDeps {
  readonly paths: Paths;
  readonly home: string;
  readonly adapters: AdapterRegistry;
  readonly spawnAgent: SpawnAgent;
  readonly now: () => Date;
  /** ロックを待つときの間隔（テスト用） */
  readonly lockPollMs?: number;
}

/** schedule：launchd からの起動。manual：`agent-cron run <id> --now` で今すぐ動かす */
export type Trigger = "schedule" | "manual";

export type RunResult =
  | { readonly kind: "skipped"; readonly reason: string }
  | { readonly kind: "ran"; readonly status: RunStatus; readonly summary: string; readonly runDir: string }
  | { readonly kind: "not_run"; readonly status: RunStatus; readonly summary: string };

/** 手動で動かすとき、ほかの予約が終わるのを待つ時間 */
const MANUAL_LOCK_WAIT_MS = 10 * 60_000;

async function notify(deps: RunDeps, jobId: string, description: string | undefined, o: RunOutcome) {
  await sendNotification(
    deps.paths,
    buildNotification({ jobId, description, status: o.status, summary: o.summary, now: deps.now() }),
  );
}

async function markOnceHandled(deps: RunDeps, lj: LoadedJob): Promise<void> {
  if (!("once" in lj.job.schedule)) return;
  await writeJobState(deps.paths, {
    schemaVersion: 1,
    id: lj.job.id,
    onceHandledAt: toIsoWithOffset(deps.now()),
    onceHandledFor: lj.job.schedule.once,
  });
}

export async function runJob(deps: RunDeps, id: string, trigger: Trigger): Promise<RunResult> {
  let lj: LoadedJob;
  let config: AppConfig;
  try {
    config = await loadConfig(deps.paths);
    lj = await loadJob(deps.paths, id);
  } catch (e) {
    // 設定が壊れていると、予約が動かないまま気づけないので通知する
    const summary = `予約の設定を読めなかったので実行しなかった：${e instanceof Error ? e.message : String(e)}`;
    await notify(deps, id, undefined, { status: "failed", summary });
    return { kind: "not_run", status: "failed", summary };
  }
  const { job } = lj;

  let scheduledFor: Date | null = null;
  if (trigger === "schedule") {
    if (!job.enabled) return { kind: "skipped", reason: "enabled が false" };
    if (isOnceHandled(job, await readJobState(deps.paths, id))) {
      return { kind: "skipped", reason: "一回きりの予約で、処理済み" };
    }
    const due = checkDue(job.schedule, deps.now(), job.maxDelayMinutes);
    if (due.kind === "not_yet") return { kind: "skipped", reason: "予約時刻ではない" };
    scheduledFor = due.scheduledFor;
    if (due.kind === "too_late") {
      await markOnceHandled(deps, lj);
      const late = Math.round((deps.now().getTime() - due.scheduledFor.getTime()) / 60_000);
      const summary = `予約時刻（${toIsoWithOffset(due.scheduledFor)}）から${late}分遅れて起動されたので、実行しなかった（許容は${job.maxDelayMinutes}分）。`;
      await notify(deps, id, job.description, { status: "failed", summary });
      return { kind: "not_run", status: "failed", summary };
    }
  }

  const adapter = deps.adapters[lj.agent];
  const ctx = { job, options: lj.options, config, paths: deps.paths, home: deps.home };
  const notReady = adapter.checkReady(ctx);
  if (notReady) {
    const summary = `実行に必要な設定が足りないので実行しなかった：${notReady}`;
    await notify(deps, id, job.description, { status: "failed", summary });
    return { kind: "not_run", status: "failed", summary };
  }

  const lockDeadline = scheduledFor
    ? new Date(scheduledFor.getTime() + job.maxDelayMinutes * 60_000)
    : new Date(deps.now().getTime() + MANUAL_LOCK_WAIT_MS);
  const lock = await acquireLock(deps.paths.lockFile, lockDeadline, deps.now, deps.lockPollMs);
  if (!lock) {
    if (trigger === "schedule") await markOnceHandled(deps, lj);
    const summary = "ほかの予約が実行中で、待っても順番が来なかったので実行しなかった。";
    await notify(deps, id, job.description, { status: "failed", summary });
    return { kind: "not_run", status: "failed", summary };
  }

  try {
    // 一回きりの予約は、実行の前に処理済みにする。途中で落ちても、確定操作を2回しないため
    if (trigger === "schedule") await markOnceHandled(deps, lj);

    const startedAt = deps.now();
    const runDir = path.join(deps.paths.runsDir, id, toFileSafeStamp(startedAt));
    await fs.mkdir(runDir, { recursive: true });

    let result: ProcessResult;
    let outcome: RunOutcome;
    try {
      result = await deps.spawnAgent(adapter.buildInvocation(ctx), {
        timeoutMs: job.timeoutMinutes * 60_000,
        stdoutFile: path.join(runDir, "stdout.txt"),
        stderrFile: path.join(runDir, "stderr.txt"),
      });
      outcome = adapter.interpretResult(result);
    } catch (e) {
      result = { exitCode: null, signal: null, timedOut: false, stdout: "", stderr: String(e) };
      outcome = { status: "failed", summary: `エージェントを起動できなかった：${e instanceof Error ? e.message : String(e)}` };
    }

    const record = RunRecord.parse({
      schemaVersion: 1,
      jobId: id,
      agent: lj.agent,
      trigger,
      scheduledFor: scheduledFor ? toIsoWithOffset(scheduledFor) : null,
      startedAt: toIsoWithOffset(startedAt),
      finishedAt: toIsoWithOffset(deps.now()),
      status: outcome.status,
      summary: outcome.summary,
      exitCode: result.exitCode,
      timedOut: result.timedOut,
    });
    await writeFileAtomic(path.join(runDir, "run.json"), JSON.stringify(record, null, 2) + "\n");
    await notify(deps, id, job.description, outcome);
    return { kind: "ran", status: outcome.status, summary: outcome.summary, runDir };
  } finally {
    await lock.release();
  }
}
