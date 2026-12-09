import os from "node:os";
import path from "node:path";

/**
 * agent-cron が読み書きする場所。テストでは一時フォルダを根にして作る。
 * 置き場所は並行開発の共通ルール（設定は ~/.config/<名前>/、状態は
 * ~/Library/Application Support/<名前>/、ログは ~/Library/Logs/<名前>/）に従う。
 */
export interface Paths {
  readonly configDir: string;
  readonly configFile: string;
  readonly jobsDir: string;
  readonly stateDir: string;
  readonly jobStateDir: string;
  readonly tmpDir: string;
  readonly lockFile: string;
  readonly logsDir: string;
  readonly runsDir: string;
  readonly launchdLogsDir: string;
  readonly launchAgentsDir: string;
  /** server-console の通知の受け口（インターフェースの取り決めで決まっている） */
  readonly inboxDir: string;
  /** 生成する LaunchAgent のラベルの接頭辞。ここに予約の id を続ける */
  readonly labelPrefix: string;
}

export function pathsFor(home: string, userName: string): Paths {
  const configDir = path.join(home, ".config", "agent-cron");
  const stateDir = path.join(home, "Library", "Application Support", "agent-cron");
  const logsDir = path.join(home, "Library", "Logs", "agent-cron");
  return {
    configDir,
    configFile: path.join(configDir, "config.json"),
    jobsDir: path.join(configDir, "jobs"),
    stateDir,
    jobStateDir: path.join(stateDir, "jobs"),
    // 通知の一時ファイルは inbox/ と同じボリューム（~/Library の下）に置く
    tmpDir: path.join(stateDir, "tmp"),
    lockFile: path.join(stateDir, "run.lock"),
    logsDir,
    runsDir: path.join(logsDir, "runs"),
    launchdLogsDir: path.join(logsDir, "launchd"),
    launchAgentsDir: path.join(home, "Library", "LaunchAgents"),
    inboxDir: path.join(home, "Library", "Application Support", "server-console", "inbox"),
    // ラベルは com.<ユーザー名>.<リポジトリ名>. で始める（共通ルール）。
    // ユーザー名をコードに書かないよう、実行時に読む
    labelPrefix: `com.${userName}.agent-cron.job.`,
  };
}

export function defaultPaths(): Paths {
  return pathsFor(os.homedir(), os.userInfo().username);
}
