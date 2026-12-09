import { z } from "zod";
import { AGENT_NAMES } from "./adapters/names.js";

/** 予約の id。LaunchAgent のラベルとファイル名に使うので、英小文字・数字・ハイフンだけにする */
export const JobId = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "id は英小文字・数字・ハイフンだけ（先頭と末尾はハイフン以外）");

/**
 * 繰り返しの予約の1件。launchd の StartCalendarInterval に変換する。
 * - minute は必須。省くと launchd では「毎分」になるため
 * - day と weekday を両方指定することは禁止。crontab では「どちらかに合えば実行」で、
 *   launchd も同じとは限らない（マニュアルは「crontab と似ている」としか書いていない）
 */
export const CalendarEntry = z
  .strictObject({
    month: z.int().min(1).max(12).optional(),
    day: z.int().min(1).max(31).optional(),
    weekday: z.int().min(0).max(7).optional(), // 0 と 7 が日曜（launchd.plist(5)）
    hour: z.int().min(0).max(23).optional(),
    minute: z.int().min(0).max(59),
  })
  .refine((c) => !(c.day !== undefined && c.weekday !== undefined), {
    message: "day と weekday は同時に指定できない",
  });
export type CalendarEntry = z.infer<typeof CalendarEntry>;

export const Schedule = z.union([
  z.strictObject({
    /** 一回きり。秒は 0 にする（launchd は分の単位で起動するため） */
    once: z.iso
      .datetime({ offset: true })
      .refine((s) => new Date(s).getSeconds() === 0 && new Date(s).getMilliseconds() === 0, {
        message: "once の秒は 0 にする",
      }),
  }),
  z.strictObject({
    calendar: z.array(CalendarEntry).min(1),
  }),
]);
export type Schedule = z.infer<typeof Schedule>;

/**
 * 予約のファイル（~/.config/agent-cron/jobs/<id>.json）。
 * options の中身はエージェントごとに違うので、ここでは形を決めず、アダプタの optionsSchema で検証する。
 */
export const JobFile = z.strictObject({
  schemaVersion: z.literal(1),
  id: JobId,
  agent: z.enum(AGENT_NAMES),
  description: z.string().optional(),
  prompt: z.string().min(1),
  schedule: Schedule,
  enabled: z.boolean().default(true),
  /** エージェントを止めるまでの時間 */
  timeoutMinutes: z.int().min(1).max(240).default(30),
  /** 予約時刻からこれ以上遅れたら実行しない（スリープから起きたときなど） */
  maxDelayMinutes: z.int().min(0).max(1440).default(10),
  options: z.record(z.string(), z.unknown()).default({}),
});
export type JobFile = z.infer<typeof JobFile>;

/** ~/.config/agent-cron/config.json。マシンごとの値（実際の deviceId など）はここに置き、リポジトリには入れない */
export const AppConfig = z.strictObject({
  schemaVersion: z.literal(1),
  claude: z
    .strictObject({
      /** claude の実行ファイルの絶対パス。省くと ~/.local/bin/claude */
      command: z.string().startsWith("/").optional(),
      /** 予約の作業で使う Chrome の deviceId（list_connected_browsers で確かめた値） */
      chromeDeviceId: z.string().min(1).optional(),
    })
    .default({}),
  /** launchd から起動するときの PATH */
  path: z.string().optional(),
});
export type AppConfig = z.infer<typeof AppConfig>;

/** 一回きりの予約を実行したかの記録（~/Library/Application Support/agent-cron/jobs/<id>.json） */
export const JobState = z.strictObject({
  schemaVersion: z.literal(1),
  id: JobId,
  /** 一回きりの予約を処理した（実行した、または遅れすぎて見送った）時刻 */
  onceHandledAt: z.string().nullable(),
  /** どの once の値に対して処理したか。予約の時刻を書き換えたら、もう一度動くようにする */
  onceHandledFor: z.string().nullable(),
});
export type JobState = z.infer<typeof JobState>;

export const RUN_STATUSES = ["succeeded", "failed", "stopped_logged_out", "stopped_unexpected"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

/** 実行ログの結果（~/Library/Logs/agent-cron/runs/<id>/<時刻>/run.json） */
export const RunRecord = z.strictObject({
  schemaVersion: z.literal(1),
  jobId: JobId,
  agent: z.enum(AGENT_NAMES),
  trigger: z.enum(["schedule", "manual"]),
  scheduledFor: z.string().nullable(),
  startedAt: z.string(),
  finishedAt: z.string(),
  status: z.enum(RUN_STATUSES),
  summary: z.string(),
  exitCode: z.int().nullable(),
  timedOut: z.boolean(),
});
export type RunRecord = z.infer<typeof RunRecord>;
