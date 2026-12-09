import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import { writeFileAtomic } from "./fsutil.js";
import type { Paths } from "./paths.js";
import type { RunStatus } from "./schema.js";
import { toIsoWithOffset } from "./time.js";

/**
 * server-console への通知。形はインターフェースの取り決め（正本）の「通知」に従う。
 * 取り決めを変えるときは、先に設計メモを更新してから、ここを変える。
 */
export const AGENT_CRON_KINDS = [
  "job_succeeded",
  "job_failed",
  "job_stopped_logged_out",
  "job_stopped_unexpected",
] as const;

export const Notification = z.strictObject({
  schemaVersion: z.literal(1),
  id: z.uuid(),
  source: z.literal("agent-cron"),
  kind: z.enum(AGENT_CRON_KINDS),
  severity: z.enum(["info", "warning", "error"]),
  title: z.string().min(1),
  body: z.string(),
  createdAt: z.iso.datetime({ offset: true }),
});
export type Notification = z.infer<typeof Notification>;

const BY_STATUS = {
  succeeded: { kind: "job_succeeded", severity: "info", verb: "終わりました" },
  failed: { kind: "job_failed", severity: "error", verb: "失敗しました" },
  stopped_logged_out: { kind: "job_stopped_logged_out", severity: "warning", verb: "ログインが切れていたので止めました" },
  stopped_unexpected: { kind: "job_stopped_unexpected", severity: "warning", verb: "想定と違う状況だったので止めました" },
} as const satisfies Record<RunStatus, { kind: Notification["kind"]; severity: Notification["severity"]; verb: string }>;

export function buildNotification(args: {
  jobId: string;
  description: string | undefined;
  status: RunStatus;
  summary: string;
  now: Date;
  id?: string;
}): Notification {
  const m = BY_STATUS[args.status];
  const name = args.description ? `${args.description}（${args.jobId}）` : args.jobId;
  return Notification.parse({
    schemaVersion: 1,
    id: args.id ?? randomUUID(),
    source: "agent-cron",
    kind: m.kind,
    severity: m.severity,
    title: `予約した作業が${m.verb}：${name}`,
    body: args.summary,
    createdAt: toIsoWithOffset(args.now),
  });
}

/** 一時ファイルを inbox/ の外（同じボリューム）に書いてから、inbox/<id>.json に移す */
export async function sendNotification(paths: Paths, n: Notification): Promise<string> {
  const file = path.join(paths.inboxDir, `${n.id}.json`);
  await writeFileAtomic(file, JSON.stringify(n, null, 2) + "\n", paths.tmpDir);
  return file;
}
