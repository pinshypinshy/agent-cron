import fs from "node:fs/promises";
import type { AdapterRegistry } from "./adapters/index.js";
import { exists, writeFileAtomic } from "./fsutil.js";
import { ConfigError, jobFilePath, loadConfig, parseJob } from "./jobs.js";
import type { Paths } from "./paths.js";
import { nextOccurrence } from "./schedule.js";
import type { JobFile } from "./schema.js";

/**
 * 予約を足す・消す。ほかのセッションの Claude は、予約のファイルを直接書かずにこれを使う。
 * 書く前に検証するので、形の正しくない予約のファイルが置かれることはない。
 * LaunchAgent への反映（sync）は呼び出し側で行う。
 */
export interface RegisterDeps {
  readonly paths: Paths;
  readonly home: string;
  readonly adapters: AdapterRegistry;
  readonly now: Date;
}

export class RegisterError extends Error {}

export async function addJob(
  deps: RegisterDeps,
  raw: unknown,
  opts: { replace: boolean },
): Promise<{ job: JobFile; next: Date; replaced: boolean }> {
  let parsed: ReturnType<typeof parseJob>;
  try {
    parsed = parseJob(raw, "予約");
  } catch (e) {
    throw new RegisterError(e instanceof ConfigError ? e.message : String(e));
  }
  const { job } = parsed;
  const file = jobFilePath(deps.paths, job.id);
  const already = await exists(file);
  if (already && !opts.replace) {
    throw new RegisterError(`id ${job.id} の予約はすでにある。置き換えるなら --replace を付ける`);
  }
  if (!job.enabled) throw new RegisterError("enabled が false の予約は登録しない");

  const next = nextOccurrence(job.schedule, deps.now);
  if (!next) throw new RegisterError("予約の時刻が過ぎている");

  const config = await loadConfig(deps.paths);
  const notReady = deps.adapters[parsed.agent].checkReady({
    job,
    options: parsed.options,
    config,
    paths: deps.paths,
    home: deps.home,
  });
  if (notReady) throw new RegisterError(notReady);

  // 既定値で埋めた形ではなく、渡された形のまま書く（あとで読む人に、指定したものだけが見えるように）
  await writeFileAtomic(file, JSON.stringify(raw, null, 2) + "\n", deps.paths.tmpDir);
  return { job, next, replaced: already };
}

export async function removeJob(paths: Paths, id: string): Promise<void> {
  const file = jobFilePath(paths, id);
  if (!(await exists(file))) throw new RegisterError(`id ${id} の予約はない`);
  await fs.rm(file);
}
