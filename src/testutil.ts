import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Launchctl } from "./launchctl.js";
import { pathsFor, type Paths } from "./paths.js";

/** テスト用の架空の値 */
export const TEST_USER = "testuser";
export const TEST_DEVICE_ID = "00000000-0000-4000-8000-000000000000";

export async function tempHome(): Promise<{ home: string; paths: Paths; cleanup: () => Promise<void> }> {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "agent-cron-test-"));
  return { home, paths: pathsFor(home, TEST_USER), cleanup: () => fs.rm(home, { recursive: true, force: true }) };
}

export async function writeJson(file: string, value: unknown): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(value, null, 2));
}

export async function writeConfig(paths: Paths, value: unknown = { schemaVersion: 1, claude: { chromeDeviceId: TEST_DEVICE_ID } }) {
  await writeJson(paths.configFile, value);
}

export async function writeJob(paths: Paths, job: Record<string, unknown> & { id: string }) {
  await writeJson(path.join(paths.jobsDir, `${job.id}.json`), { schemaVersion: 1, agent: "claude", ...job });
}

export function fakeLaunchctl(): Launchctl & { loaded: Set<string>; calls: string[] } {
  const loaded = new Set<string>();
  const calls: string[] = [];
  return {
    loaded,
    calls,
    async bootstrap(plistPath) {
      calls.push(`bootstrap ${path.basename(plistPath)}`);
      loaded.add(path.basename(plistPath, ".plist"));
    },
    async bootout(label) {
      calls.push(`bootout ${label}`);
      loaded.delete(label);
    },
    async isLoaded(label) {
      return loaded.has(label);
    },
  };
}

/** このマシンの時間帯での日時（月は1〜12） */
export function local(y: number, mo: number, d: number, h = 0, mi = 0, s = 0): Date {
  return new Date(y, mo - 1, d, h, mi, s);
}
