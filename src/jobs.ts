import path from "node:path";
import { z } from "zod";
import { adapters } from "./adapters/index.js";
import type { AgentName } from "./adapters/names.js";
import { exists, listFiles, readJsonFile, writeFileAtomic } from "./fsutil.js";
import type { Paths } from "./paths.js";
import { AppConfig, JobFile, JobState } from "./schema.js";

/** 予約のファイルを読んで検証したもの。options はアダプタのスキーマで検証済み */
export interface LoadedJob {
  readonly file: string;
  readonly job: JobFile;
  readonly agent: AgentName;
  readonly options: unknown;
}

export class ConfigError extends Error {
  constructor(
    readonly file: string,
    message: string,
  ) {
    super(`${file}: ${message}`);
  }
}

function describeError(e: unknown): string {
  if (e instanceof z.ZodError) return "\n" + z.prettifyError(e);
  if (e instanceof SyntaxError) return `JSON として読めない（${e.message}）`;
  return String(e);
}

export async function loadConfig(paths: Paths): Promise<AppConfig> {
  if (!(await exists(paths.configFile))) return AppConfig.parse({ schemaVersion: 1 });
  try {
    return AppConfig.parse(await readJsonFile(paths.configFile));
  } catch (e) {
    throw new ConfigError(paths.configFile, describeError(e));
  }
}

/** 予約の中身を検証する。options はアダプタのスキーマで検証する。where はエラーの表示に使う */
export function parseJob(raw: unknown, where: string): { job: JobFile; agent: AgentName; options: unknown } {
  let job: JobFile;
  try {
    job = JobFile.parse(raw);
  } catch (e) {
    throw new ConfigError(where, describeError(e));
  }
  const adapter = adapters[job.agent];
  const parsed = adapter.optionsSchema.safeParse(job.options);
  if (!parsed.success) throw new ConfigError(where, "options が正しくない" + describeError(parsed.error));
  return { job, agent: job.agent, options: parsed.data };
}

export async function loadJobFile(file: string): Promise<LoadedJob> {
  let raw: unknown;
  try {
    raw = await readJsonFile(file);
  } catch (e) {
    throw new ConfigError(file, describeError(e));
  }
  const parsed = parseJob(raw, file);
  if (path.basename(file) !== `${parsed.job.id}.json`) {
    throw new ConfigError(file, `ファイル名は ${parsed.job.id}.json にする（id と合わせる）`);
  }
  return { file, ...parsed };
}

export function jobFilePath(paths: Paths, id: string): string {
  return path.join(paths.jobsDir, `${id}.json`);
}

export interface LoadAllResult {
  readonly jobs: LoadedJob[];
  readonly errors: ConfigError[];
}

/** すべての予約を読む。読めないファイルがあっても止めず、errors に集める */
export async function loadAllJobs(paths: Paths): Promise<LoadAllResult> {
  const jobs: LoadedJob[] = [];
  const errors: ConfigError[] = [];
  for (const name of await listFiles(paths.jobsDir, ".json")) {
    try {
      jobs.push(await loadJobFile(path.join(paths.jobsDir, name)));
    } catch (e) {
      errors.push(e instanceof ConfigError ? e : new ConfigError(name, String(e)));
    }
  }
  return { jobs, errors };
}

export async function loadJob(paths: Paths, id: string): Promise<LoadedJob> {
  return loadJobFile(path.join(paths.jobsDir, `${id}.json`));
}

function stateFile(paths: Paths, id: string): string {
  return path.join(paths.jobStateDir, `${id}.json`);
}

export async function readJobState(paths: Paths, id: string): Promise<JobState> {
  const file = stateFile(paths, id);
  if (!(await exists(file))) return { schemaVersion: 1, id, onceHandledAt: null, onceHandledFor: null };
  try {
    return JobState.parse(await readJsonFile(file));
  } catch (e) {
    throw new ConfigError(file, describeError(e));
  }
}

export async function writeJobState(paths: Paths, state: JobState): Promise<void> {
  await writeFileAtomic(stateFile(paths, state.id), JSON.stringify(state, null, 2) + "\n", paths.tmpDir);
}

/** 一回きりの予約を、今の once の値について処理済みか */
export function isOnceHandled(job: JobFile, state: JobState): boolean {
  return "once" in job.schedule && state.onceHandledFor === job.schedule.once && state.onceHandledAt !== null;
}
