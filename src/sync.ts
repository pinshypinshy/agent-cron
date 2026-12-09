import fs from "node:fs/promises";
import path from "node:path";
import type { AdapterRegistry } from "./adapters/index.js";
import { writeFileAtomic, listFiles } from "./fsutil.js";
import { isOnceHandled, loadAllJobs, loadConfig, readJobState, type LoadedJob } from "./jobs.js";
import type { Launchctl } from "./launchctl.js";
import type { Paths } from "./paths.js";
import { renderJobPlist } from "./plist.js";
import { toLaunchdCalendars } from "./schedule.js";
import type { AppConfig } from "./schema.js";

export interface SyncDeps {
  readonly paths: Paths;
  readonly home: string;
  readonly adapters: AdapterRegistry;
  readonly launchctl: Launchctl;
  readonly now: Date;
  /** plist から起動する node と cli.js の絶対パス */
  readonly nodePath: string;
  readonly cliPath: string;
}

export interface SyncReport {
  readonly errors: string[];
  readonly added: string[];
  readonly updated: string[];
  readonly unchanged: string[];
  readonly removed: string[];
  /** 予約のファイルはあるが、LaunchAgent を置かないもの */
  readonly skipped: { id: string; reason: string }[];
}

export const DEFAULT_PATH = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

export function labelFor(paths: Paths, id: string): string {
  return paths.labelPrefix + id;
}

function pathEnv(config: AppConfig, home: string): string {
  return config.path ?? `${path.join(home, ".local", "bin")}:${DEFAULT_PATH}`;
}

export function plistFor(deps: SyncDeps, config: AppConfig, job: LoadedJob["job"]): string {
  const { paths } = deps;
  return renderJobPlist({
    label: labelFor(paths, job.id),
    programArguments: [deps.nodePath, deps.cliPath, "run", job.id],
    calendars: toLaunchdCalendars(job.schedule),
    workingDirectory: paths.stateDir,
    stdoutPath: path.join(paths.launchdLogsDir, `${job.id}.out.log`),
    stderrPath: path.join(paths.launchdLogsDir, `${job.id}.err.log`),
    pathEnv: pathEnv(config, deps.home),
  });
}

/** LaunchAgent を置かない理由。置くなら null */
async function skipReason(deps: SyncDeps, config: AppConfig, lj: LoadedJob): Promise<string | null> {
  const { job } = lj;
  if (!job.enabled) return "enabled が false";
  if ("once" in job.schedule) {
    const state = await readJobState(deps.paths, job.id);
    if (isOnceHandled(job, state)) return "一回きりの予約で、処理済み";
    const at = new Date(job.schedule.once).getTime();
    if (deps.now.getTime() > at + job.maxDelayMinutes * 60_000) return "一回きりの予約で、時刻を過ぎている";
  }
  const adapter = deps.adapters[lj.agent];
  const notReady = adapter.checkReady({ job, options: lj.options, config, paths: deps.paths, home: deps.home });
  if (notReady) return notReady;
  return null;
}

/**
 * 予約のファイルから LaunchAgent を作り直す。
 * 読めない予約のファイルが1つでもあれば、何も変えずにエラーを返す（壊れた設定で既存の予約を消さないため）。
 * 触るのは、ラベルが自分の接頭辞で始まる plist だけ。
 */
export async function sync(deps: SyncDeps): Promise<SyncReport> {
  const { paths, launchctl } = deps;
  const report: SyncReport = { errors: [], added: [], updated: [], unchanged: [], removed: [], skipped: [] };

  let config: AppConfig;
  try {
    config = await loadConfig(paths);
  } catch (e) {
    report.errors.push(String(e instanceof Error ? e.message : e));
    return report;
  }
  const { jobs, errors } = await loadAllJobs(paths);
  if (errors.length > 0) {
    report.errors.push(...errors.map((e) => e.message));
    return report;
  }

  const desired = new Map<string, { id: string; content: string }>();
  for (const lj of jobs) {
    const reason = await skipReason(deps, config, lj);
    if (reason) {
      report.skipped.push({ id: lj.job.id, reason });
      continue;
    }
    desired.set(labelFor(paths, lj.job.id), { id: lj.job.id, content: plistFor(deps, config, lj.job) });
  }

  await fs.mkdir(paths.launchdLogsDir, { recursive: true });
  await fs.mkdir(paths.stateDir, { recursive: true });

  for (const [label, { id, content }] of desired) {
    const file = path.join(paths.launchAgentsDir, `${label}.plist`);
    const current = await fs.readFile(file, "utf8").catch(() => null);
    if (current === content && (await launchctl.isLoaded(label))) {
      report.unchanged.push(id);
      continue;
    }
    await writeFileAtomic(file, content);
    await launchctl.bootout(label);
    await launchctl.bootstrap(file);
    (current === null ? report.added : report.updated).push(id);
  }

  for (const name of await listFiles(paths.launchAgentsDir, ".plist")) {
    const label = name.slice(0, -".plist".length);
    if (!label.startsWith(paths.labelPrefix) || desired.has(label)) continue;
    await launchctl.bootout(label);
    await fs.rm(path.join(paths.launchAgentsDir, name), { force: true });
    report.removed.push(label.slice(paths.labelPrefix.length));
  }
  return report;
}
