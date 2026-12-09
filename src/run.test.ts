import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { adapters } from "./adapters/index.js";
import type { Invocation, ProcessResult } from "./adapters/types.js";
import { readJsonFile } from "./fsutil.js";
import { Notification } from "./notify.js";
import { runJob, type RunDeps } from "./run.js";
import { RunRecord } from "./schema.js";
import type { SpawnAgent } from "./spawn.js";
import { local, tempHome, writeConfig, writeJob } from "./testutil.js";
import { toIsoWithOffset } from "./time.js";

const at = local(2030, 3, 4, 9, 0);

function fakeSpawn(structured: unknown): SpawnAgent & { calls: Invocation[] } {
  const calls: Invocation[] = [];
  const fn: SpawnAgent = async (inv, opts): Promise<ProcessResult> => {
    calls.push(inv);
    const stdout = JSON.stringify({ type: "result", subtype: "success", is_error: false, structured_output: structured, permission_denials: [] });
    await fs.writeFile(opts.stdoutFile, stdout);
    await fs.writeFile(opts.stderrFile, "");
    return { exitCode: 0, signal: null, timedOut: false, stdout, stderr: "" };
  };
  return Object.assign(fn, { calls });
}

async function setup(nowDate: Date, structured: unknown = { outcome: "succeeded", summary: "終わった" }) {
  const t = await tempHome();
  await writeConfig(t.paths);
  const spawn = fakeSpawn(structured);
  const deps: RunDeps = { paths: t.paths, home: t.home, adapters, spawnAgent: spawn, now: () => nowDate, lockPollMs: 10 };
  return { ...t, spawn, deps };
}

async function inbox(dir: string): Promise<Notification[]> {
  const names = (await fs.readdir(dir).catch(() => [] as string[])).filter((n) => n.endsWith(".json"));
  return Promise.all(names.map(async (n) => Notification.parse(await readJsonFile(path.join(dir, n)))));
}

test("予約時刻に起動されたら実行し、実行ログと取り決めどおりの通知を残す。2回目は動かない", async () => {
  const s = await setup(local(2030, 3, 4, 9, 0, 3));
  try {
    await writeJob(s.paths, { id: "once", description: "テスト", prompt: "x", schedule: { once: toIsoWithOffset(at) } });
    const r = await runJob(s.deps, "once", "schedule");
    assert.equal(r.kind, "ran");
    assert.equal(s.spawn.calls.length, 1);

    if (r.kind !== "ran") throw new Error();
    const rec = RunRecord.parse(await readJsonFile(path.join(r.runDir, "run.json")));
    assert.equal(rec.status, "succeeded");
    assert.equal(rec.scheduledFor, toIsoWithOffset(at));

    const ns = await inbox(s.paths.inboxDir);
    assert.equal(ns.length, 1);
    assert.equal(ns[0]!.kind, "job_succeeded");
    assert.equal(ns[0]!.severity, "info");
    assert.equal(ns[0]!.body, "終わった");
    assert.equal(path.basename((await fs.readdir(s.paths.inboxDir))[0]!), `${ns[0]!.id}.json`);
    // 一時ファイルが inbox/ に残っていない
    assert.deepEqual((await fs.readdir(s.paths.inboxDir)).filter((n) => !n.endsWith(".json")), []);

    const r2 = await runJob(s.deps, "once", "schedule");
    assert.deepEqual(r2, { kind: "skipped", reason: "一回きりの予約で、処理済み" });
    assert.equal(s.spawn.calls.length, 1);
  } finally {
    await s.cleanup();
  }
});

test("遅れすぎたら実行せず、失敗を通知する", async () => {
  const s = await setup(local(2030, 3, 4, 9, 30));
  try {
    await writeJob(s.paths, { id: "once", prompt: "x", maxDelayMinutes: 10, schedule: { once: toIsoWithOffset(at) } });
    const r = await runJob(s.deps, "once", "schedule");
    assert.equal(r.kind, "not_run");
    assert.equal(s.spawn.calls.length, 0);
    const ns = await inbox(s.paths.inboxDir);
    assert.equal(ns[0]?.kind, "job_failed");
    assert.match(ns[0]!.body, /30分遅れて/);
  } finally {
    await s.cleanup();
  }
});

test("別の年の同じ日付に起動されても、一回きりの予約は動かない", async () => {
  const s = await setup(local(2029, 3, 4, 9, 0));
  try {
    await writeJob(s.paths, { id: "once", prompt: "x", schedule: { once: toIsoWithOffset(at) } });
    const r = await runJob(s.deps, "once", "schedule");
    assert.equal(r.kind, "skipped");
    assert.deepEqual(await inbox(s.paths.inboxDir), []);
  } finally {
    await s.cleanup();
  }
});

test("ログイン切れで止まったら warning で通知する", async () => {
  const s = await setup(local(2030, 3, 4, 9, 0), { outcome: "stopped_logged_out", summary: "ログイン画面が出た" });
  try {
    await writeJob(s.paths, { id: "daily", prompt: "x", schedule: { calendar: [{ hour: 9, minute: 0 }] } });
    const r = await runJob(s.deps, "daily", "schedule");
    assert.equal(r.kind === "ran" && r.status, "stopped_logged_out");
    const ns = await inbox(s.paths.inboxDir);
    assert.equal(ns[0]?.kind, "job_stopped_logged_out");
    assert.equal(ns[0]?.severity, "warning");
  } finally {
    await s.cleanup();
  }
});

test("--now は時刻を確かめずに動かし、一回きりの予約を処理済みにしない", async () => {
  const s = await setup(local(2030, 1, 1, 0, 0));
  try {
    await writeJob(s.paths, { id: "once", prompt: "x", schedule: { once: toIsoWithOffset(at) } });
    assert.equal((await runJob(s.deps, "once", "manual")).kind, "ran");
    await fs.access(path.join(s.paths.jobStateDir, "once.json")).then(
      () => assert.fail("処理済みにしてはいけない"),
      () => undefined,
    );
  } finally {
    await s.cleanup();
  }
});

test("ほかの予約が実行中なら、待っても取れなければ実行しない", async () => {
  const s = await setup(local(2030, 3, 4, 9, 0));
  try {
    await writeJob(s.paths, { id: "daily", prompt: "x", maxDelayMinutes: 0, schedule: { calendar: [{ hour: 9, minute: 0 }] } });
    await fs.mkdir(path.dirname(s.paths.lockFile), { recursive: true });
    await fs.writeFile(s.paths.lockFile, String(process.pid)); // 生きているプロセスが持っているロック
    const r = await runJob(s.deps, "daily", "schedule");
    assert.equal(r.kind, "not_run");
    assert.equal(s.spawn.calls.length, 0);
    assert.equal(await fs.readFile(s.paths.lockFile, "utf8"), String(process.pid));
  } finally {
    await s.cleanup();
  }
});

test("持ち主のいない古いロックは取り直す", async () => {
  const s = await setup(local(2030, 3, 4, 9, 0));
  try {
    await writeJob(s.paths, { id: "daily", prompt: "x", schedule: { calendar: [{ hour: 9, minute: 0 }] } });
    await fs.mkdir(path.dirname(s.paths.lockFile), { recursive: true });
    await fs.writeFile(s.paths.lockFile, "999999");
    assert.equal((await runJob(s.deps, "daily", "schedule")).kind, "ran");
    await assert.rejects(fs.access(s.paths.lockFile));
  } finally {
    await s.cleanup();
  }
});

test("予約のファイルが読めなければ、失敗を通知する", async () => {
  const s = await setup(local(2030, 3, 4, 9, 0));
  try {
    await writeJob(s.paths, { id: "bad", prompt: "", schedule: { calendar: [{ minute: 0 }] } });
    const r = await runJob(s.deps, "bad", "schedule");
    assert.equal(r.kind, "not_run");
    assert.equal((await inbox(s.paths.inboxDir))[0]?.kind, "job_failed");
  } finally {
    await s.cleanup();
  }
});
