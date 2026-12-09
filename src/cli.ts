#!/usr/bin/env node
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { adapters as concreteAdapters, type AdapterRegistry } from "./adapters/index.js";
import { readJsonFile } from "./fsutil.js";
import { loadAllJobs, loadConfig, readJobState, isOnceHandled } from "./jobs.js";
import { systemLaunchctl } from "./launchctl.js";
import { defaultPaths, type Paths } from "./paths.js";
import { runJob } from "./run.js";
import { nextOccurrence } from "./schedule.js";
import { addJob, RegisterError, removeJob } from "./register.js";
import { RunRecord } from "./schema.js";
import { spawnAgent } from "./spawn.js";
import { labelFor, sync } from "./sync.js";
import { toIsoWithOffset } from "./time.js";

const USAGE = `使い方:
  agent-cron add [--replace] < job.json
                               予約を検証して足し、LaunchAgent に反映する（標準入力に予約の JSON を渡す）
  agent-cron remove <id>       予約を消し、LaunchAgent から外す
  agent-cron sync              予約のファイルから LaunchAgent を作り直す
  agent-cron run <id>          予約を実行する（launchd が予約時刻に呼ぶ。時刻でなければ何もしない）
  agent-cron run <id> --now    予約を今すぐ実行する（時刻を確かめない）
  agent-cron list              予約の一覧と、次の予約時刻、最後の結果
  agent-cron validate          予約のファイルと設定を検証する（何も変えない）

予約の JSON（add に渡す形）:
  {
    "schemaVersion": 1,
    "id": "event-check",                    英小文字・数字・ハイフン。LaunchAgent のラベルに使う
    "agent": "claude",
    "description": "短い説明",               省略可。通知のタイトルに入る
    "prompt": "作業の指示",                 確定操作をさせるなら、どの枠・どの内容かまで書く
    "schedule": { "once": "2030-03-04T09:00:00+09:00" },
    "timeoutMinutes": 30,                   省略可（既定 30）。過ぎたら止める
    "maxDelayMinutes": 10,                  省略可（既定 10）。これより遅れて起動されたら実行しない
    "options": { "chrome": true }           省略可。chrome（既定 true）、allowedTools、model、maxTurns
  }
  schedule は次のどちらか:
    { "once": "<時差付きの ISO 8601。秒は 00>" }            一回きり
    { "calendar": [{ "weekday": 1, "hour": 9, "minute": 0 }] }  繰り返し。キーは month・day・weekday・hour・minute
      minute は必須。weekday は 0 と 7 が日曜。day と weekday は同時に書けない
  予約にログインは含めない。ログイン画面が出たら、作業は止まって通知される。
  例は samples/config/jobs/ にある。`;

/** 読み込んだ予約の options はアダプタのスキーマで検証済みなので、名前で引いたアダプタにそのまま渡せる */
const adapters: AdapterRegistry = concreteAdapters;

async function lastRun(paths: Paths, id: string): Promise<RunRecord | null> {
  const dir = path.join(paths.runsDir, id);
  const stamps = await fs.readdir(dir).catch(() => [] as string[]);
  for (const stamp of stamps.sort().reverse()) {
    try {
      return RunRecord.parse(await readJsonFile(path.join(dir, stamp, "run.json")));
    } catch {
      // 実行中か、壊れている。古い方を見る
    }
  }
  return null;
}

async function syncAndReport(paths: Paths, home: string): Promise<number> {
  const report = await sync({
    paths,
    home,
    adapters,
    launchctl: systemLaunchctl(),
    now: new Date(),
    nodePath: process.execPath,
    cliPath: fileURLToPath(import.meta.url),
  });
  if (report.errors.length > 0) {
    console.error("予約のファイルにエラーがあるので、LaunchAgent は何も変えなかった:");
    for (const e of report.errors) console.error(`- ${e}`);
    return 1;
  }
  for (const [title, ids] of [
    ["追加", report.added],
    ["更新", report.updated],
    ["変更なし", report.unchanged],
    ["削除", report.removed],
  ] as const) {
    if (ids.length > 0) console.log(`${title}: ${ids.join(", ")}`);
  }
  for (const s of report.skipped) console.log(`登録しない: ${s.id}（${s.reason}）`);
  return 0;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv: string[]): Promise<number> {
  const paths = defaultPaths();
  const home = os.homedir();
  const [cmd, ...rest] = argv;

  switch (cmd) {
    case "sync":
      return syncAndReport(paths, home);

    case "add": {
      if (rest.some((f) => f !== "--replace")) {
        console.error(USAGE);
        return 2;
      }
      let raw: unknown;
      try {
        raw = JSON.parse(await readStdin());
      } catch (e) {
        console.error(`エラー: 標準入力を JSON として読めない（${e instanceof Error ? e.message : String(e)}）`);
        return 1;
      }
      try {
        const r = await addJob({ paths, home, adapters, now: new Date() }, raw, { replace: rest.includes("--replace") });
        console.log(`${r.replaced ? "置き換えた" : "足した"}: ${r.job.id}（次回 ${toIsoWithOffset(r.next)}）`);
      } catch (e) {
        if (e instanceof RegisterError) {
          console.error(`エラー: ${e.message}`);
          return 1;
        }
        throw e;
      }
      return syncAndReport(paths, home);
    }

    case "remove": {
      const [id, ...extra] = rest;
      if (!id || extra.length > 0) {
        console.error(USAGE);
        return 2;
      }
      try {
        await removeJob(paths, id);
        console.log(`消した: ${id}`);
      } catch (e) {
        if (e instanceof RegisterError) {
          console.error(`エラー: ${e.message}`);
          return 1;
        }
        throw e;
      }
      return syncAndReport(paths, home);
    }

    case "run": {
      const [id, ...flags] = rest;
      if (!id || flags.some((f) => f !== "--now")) {
        console.error(USAGE);
        return 2;
      }
      const trigger = flags.includes("--now") ? "manual" : "schedule";
      const r = await runJob({ paths, home, adapters, spawnAgent, now: () => new Date() }, id, trigger);
      const stamp = toIsoWithOffset(new Date());
      if (r.kind === "skipped") console.log(`${stamp} ${id}: 実行しない（${r.reason}）`);
      else console.log(`${stamp} ${id}: ${r.status} ${r.summary}${r.kind === "ran" ? `（ログ: ${r.runDir}）` : ""}`);
      return 0;
    }

    case "list": {
      const { jobs, errors } = await loadAllJobs(paths);
      const launchctl = systemLaunchctl();
      const now = new Date();
      for (const { job } of jobs) {
        const handled = isOnceHandled(job, await readJobState(paths, job.id));
        const next = handled ? null : nextOccurrence(job.schedule, now);
        const last = await lastRun(paths, job.id);
        console.log(
          [
            job.id,
            `agent=${job.agent}`,
            `enabled=${job.enabled}`,
            `launchd=${(await launchctl.isLoaded(labelFor(paths, job.id))) ? "登録済み" : "未登録"}`,
            `次回=${next ? toIsoWithOffset(next) : "なし"}`,
            `最後=${last ? `${last.status} ${last.startedAt}` : "なし"}`,
            job.description ? `「${job.description}」` : "",
          ]
            .filter(Boolean)
            .join("  "),
        );
      }
      for (const e of errors) console.error(`エラー: ${e.message}`);
      return errors.length > 0 ? 1 : 0;
    }

    case "validate": {
      let ok = true;
      try {
        const config = await loadConfig(paths);
        const { jobs, errors } = await loadAllJobs(paths);
        for (const e of errors) {
          console.error(`エラー: ${e.message}`);
          ok = false;
        }
        for (const lj of jobs) {
          const notReady = adapters[lj.agent].checkReady({ job: lj.job, options: lj.options, config, paths, home });
          if (notReady) {
            console.error(`エラー: ${lj.job.id}: ${notReady}`);
            ok = false;
          } else console.log(`OK: ${lj.job.id}`);
        }
      } catch (e) {
        console.error(`エラー: ${e instanceof Error ? e.message : String(e)}`);
        ok = false;
      }
      return ok ? 0 : 1;
    }

    default:
      console.error(USAGE);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (e: unknown) => {
    console.error(e instanceof Error ? (e.stack ?? e.message) : String(e));
    process.exitCode = 1;
  },
);
