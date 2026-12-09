import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { adapters } from "./adapters/index.js";
import { writeJobState } from "./jobs.js";
import { labelFor, sync } from "./sync.js";
import { fakeLaunchctl, local, tempHome, writeConfig, writeJob } from "./testutil.js";
import { toIsoWithOffset } from "./time.js";

const now = local(2030, 3, 4, 12, 0);

async function setup() {
  const t = await tempHome();
  const lc = fakeLaunchctl();
  const deps = { paths: t.paths, home: t.home, adapters, launchctl: lc, now, nodePath: "/usr/local/bin/node", cliPath: "/opt/agent-cron/dist/cli.js" };
  await writeConfig(t.paths);
  return { ...t, lc, deps };
}

test("有効な予約だけを登録し、登録しない理由を返す", async () => {
  const s = await setup();
  try {
    await writeJob(s.paths, { id: "daily", prompt: "x", schedule: { calendar: [{ hour: 9, minute: 0 }] } });
    await writeJob(s.paths, { id: "off", prompt: "x", enabled: false, schedule: { calendar: [{ minute: 0 }] } });
    await writeJob(s.paths, { id: "past", prompt: "x", schedule: { once: toIsoWithOffset(local(2030, 3, 1, 9, 0)) } });
    await writeJob(s.paths, { id: "future", prompt: "x", schedule: { once: toIsoWithOffset(local(2030, 3, 5, 9, 0)) } });

    const r = await sync(s.deps);
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.added.sort(), ["daily", "future"]);
    assert.deepEqual(r.skipped.map((x) => x.id).sort(), ["off", "past"]);
    assert.ok(s.lc.loaded.has(labelFor(s.paths, "daily")));
    const xml = await fs.readFile(path.join(s.paths.launchAgentsDir, `${labelFor(s.paths, "daily")}.plist`), "utf8");
    assert.match(xml, /<string>\/opt\/agent-cron\/dist\/cli\.js<\/string>\n    <string>run<\/string>\n    <string>daily<\/string>/);

    // 2回目は変更なし
    const r2 = await sync(s.deps);
    assert.deepEqual(r2.unchanged.sort(), ["daily", "future"]);
    assert.deepEqual(r2.added, []);
  } finally {
    await s.cleanup();
  }
});

test("処理済みの一回きりの予約と、消した予約の LaunchAgent を外す。ほかのラベルには触れない", async () => {
  const s = await setup();
  try {
    const once = toIsoWithOffset(local(2030, 3, 5, 9, 0));
    await writeJob(s.paths, { id: "future", prompt: "x", schedule: { once } });
    await writeJob(s.paths, { id: "gone", prompt: "x", schedule: { calendar: [{ minute: 0 }] } });
    await sync(s.deps);

    const other = path.join(s.paths.launchAgentsDir, "com.example.other.plist");
    await fs.writeFile(other, "x");
    await fs.rm(path.join(s.paths.jobsDir, "gone.json"));
    await writeJobState(s.paths, { schemaVersion: 1, id: "future", onceHandledAt: toIsoWithOffset(now), onceHandledFor: once });

    const r = await sync(s.deps);
    assert.deepEqual(r.removed.sort(), ["future", "gone"]);
    assert.equal(s.lc.loaded.size, 0);
    assert.equal(await fs.readFile(other, "utf8"), "x");
  } finally {
    await s.cleanup();
  }
});

test("読めない予約のファイルが1つでもあれば、何も変えない", async () => {
  const s = await setup();
  try {
    await writeJob(s.paths, { id: "daily", prompt: "x", schedule: { calendar: [{ hour: 9, minute: 0 }] } });
    await sync(s.deps);
    s.lc.calls.length = 0;

    await fs.rm(path.join(s.paths.jobsDir, "daily.json"));
    await writeJob(s.paths, { id: "broken", prompt: "x", schedule: { calendar: [{ hour: 9 }] } });
    const r = await sync(s.deps);
    assert.equal(r.errors.length, 1);
    assert.match(r.errors[0]!, /broken\.json/);
    assert.deepEqual(s.lc.calls, []);
    assert.ok(s.lc.loaded.has(labelFor(s.paths, "daily")));
  } finally {
    await s.cleanup();
  }
});

test("ファイル名と id が違う予約はエラー", async () => {
  const s = await setup();
  try {
    await writeJob(s.paths, { id: "a", prompt: "x", schedule: { calendar: [{ minute: 0 }] } });
    await fs.rename(path.join(s.paths.jobsDir, "a.json"), path.join(s.paths.jobsDir, "b.json"));
    const r = await sync(s.deps);
    assert.match(r.errors[0] ?? "", /a\.json にする/);
  } finally {
    await s.cleanup();
  }
});

test("Chrome を使う予約で deviceId が設定されていなければ登録しない", async () => {
  const s = await setup();
  try {
    await writeConfig(s.paths, { schemaVersion: 1 });
    await writeJob(s.paths, { id: "daily", prompt: "x", schedule: { calendar: [{ minute: 0 }] } });
    const r = await sync(s.deps);
    assert.deepEqual(r.added, []);
    assert.match(r.skipped[0]?.reason ?? "", /chromeDeviceId/);
  } finally {
    await s.cleanup();
  }
});
