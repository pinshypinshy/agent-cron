import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { adapters } from "./adapters/index.js";
import { readJsonFile } from "./fsutil.js";
import { loadJobFile } from "./jobs.js";
import { AGENT_CRON_KINDS, Notification } from "./notify.js";
import { AppConfig } from "./schema.js";

/** samples/ は読む側（server-console）がテストに写して使う。形が取り決めとずれていないかをここで確かめる */
const samples = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "samples");

test("通知のサンプルは、種類ごとに1つあり、スキーマに合う", async () => {
  const dir = path.join(samples, "notifications");
  const names = (await fs.readdir(dir)).sort();
  assert.deepEqual(names, [...AGENT_CRON_KINDS].map((k) => `${k}.json`).sort());
  for (const n of names) {
    const parsed = Notification.parse(await readJsonFile(path.join(dir, n)));
    assert.equal(`${parsed.kind}.json`, n);
  }
});

test("設定と予約のサンプルは、スキーマとアダプタの検証に通る", async () => {
  AppConfig.parse(await readJsonFile(path.join(samples, "config", "config.json")));
  const jobsDir = path.join(samples, "config", "jobs");
  for (const n of await fs.readdir(jobsDir)) {
    const lj = await loadJobFile(path.join(jobsDir, n));
    assert.ok(adapters[lj.agent]);
  }
});
