import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { test } from "node:test";
import { adapters } from "./adapters/index.js";
import { readJsonFile } from "./fsutil.js";
import { jobFilePath, loadJobFile } from "./jobs.js";
import { addJob, RegisterError, removeJob } from "./register.js";
import { local, tempHome, writeConfig } from "./testutil.js";
import { toIsoWithOffset } from "./time.js";

const now = local(2030, 3, 4, 12, 0);
const job = {
  schemaVersion: 1,
  id: "sample",
  agent: "claude",
  prompt: "x",
  schedule: { calendar: [{ hour: 9, minute: 0 }] },
};

async function setup() {
  const t = await tempHome();
  await writeConfig(t.paths);
  return { ...t, deps: { paths: t.paths, home: t.home, adapters, now } };
}

test("正しい予約は、渡された形のまま書き、次の時刻を返す", async () => {
  const s = await setup();
  try {
    const r = await addJob(s.deps, job, { replace: false });
    assert.deepEqual(r.next, local(2030, 3, 5, 9, 0));
    assert.deepEqual(await readJsonFile(jobFilePath(s.paths, "sample")), job);
    await loadJobFile(jobFilePath(s.paths, "sample"));
  } finally {
    await s.cleanup();
  }
});

test("形の正しくない予約は書かない", async () => {
  const s = await setup();
  try {
    await assert.rejects(addJob(s.deps, { ...job, schedule: { calendar: [{ hour: 9 }] } }, { replace: false }), RegisterError);
    await assert.rejects(addJob(s.deps, { ...job, options: { unknown: 1 } }, { replace: false }), RegisterError);
    await assert.rejects(fs.access(jobFilePath(s.paths, "sample")));
  } finally {
    await s.cleanup();
  }
});

test("同じ id は --replace がなければ拒否する", async () => {
  const s = await setup();
  try {
    await addJob(s.deps, job, { replace: false });
    await assert.rejects(addJob(s.deps, { ...job, prompt: "y" }, { replace: false }), /--replace/);
    const r = await addJob(s.deps, { ...job, prompt: "y" }, { replace: true });
    assert.equal(r.replaced, true);
    assert.equal(((await readJsonFile(jobFilePath(s.paths, "sample"))) as { prompt: string }).prompt, "y");
  } finally {
    await s.cleanup();
  }
});

test("時刻を過ぎた一回きりの予約と、準備のできていない予約は拒否する", async () => {
  const s = await setup();
  try {
    const past = { ...job, schedule: { once: toIsoWithOffset(local(2030, 3, 1, 9, 0)) } };
    await assert.rejects(addJob(s.deps, past, { replace: false }), /過ぎている/);
    await writeConfig(s.paths, { schemaVersion: 1 });
    await assert.rejects(addJob(s.deps, job, { replace: false }), /chromeDeviceId/);
  } finally {
    await s.cleanup();
  }
});

test("remove は予約のファイルを消し、ないものはエラー", async () => {
  const s = await setup();
  try {
    await addJob(s.deps, job, { replace: false });
    await removeJob(s.paths, "sample");
    await assert.rejects(fs.access(jobFilePath(s.paths, "sample")));
    await assert.rejects(removeJob(s.paths, "sample"), RegisterError);
  } finally {
    await s.cleanup();
  }
});
