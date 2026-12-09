import type { z } from "zod";
import type { Paths } from "../paths.js";
import type { AppConfig, JobFile, RunStatus } from "../schema.js";
import type { AgentName } from "./names.js";

/** エージェントを起動するコマンド。標準入力はつながない */
export interface Invocation {
  readonly command: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env?: Readonly<Record<string, string>>;
}

/** エージェントのプロセスが終わったあとの材料 */
export interface ProcessResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export interface RunOutcome {
  readonly status: RunStatus;
  /** 通知の本文に使う短いまとめ */
  readonly summary: string;
}

export interface BuildContext<Options> {
  readonly job: JobFile;
  readonly options: Options;
  readonly config: AppConfig;
  readonly paths: Paths;
  readonly home: string;
}

/**
 * エージェントごとの違い（起動するコマンド、プロンプトの渡し方、成功・失敗の判定）を閉じ込める。
 * 予約の本体（時刻、設定ファイル、sync、実行ログ、通知）はエージェントに依存しない。
 */
export interface AgentAdapter<Name extends AgentName, Options> {
  readonly name: Name;
  /** 予約のファイルの options を検証する */
  readonly optionsSchema: z.ZodType<Options>;
  /** 予約を実行できる設定がそろっているかを確かめる。足りなければ理由を返す（sync と validate で使う） */
  checkReady(ctx: BuildContext<Options>): string | null;
  buildInvocation(ctx: BuildContext<Options>): Invocation;
  interpretResult(result: ProcessResult): RunOutcome;
}
