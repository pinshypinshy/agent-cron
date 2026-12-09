import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { renderJobPlist } from "./plist.js";
import { tempHome } from "./testutil.js";

const input = {
  label: "com.testuser.agent-cron.job.sample",
  programArguments: ["/usr/local/bin/node", "/opt/a & b/cli.js", "run", "sample"],
  calendars: [{ Hour: 9, Minute: 0 }],
  workingDirectory: "/tmp",
  stdoutPath: "/tmp/out.log",
  stderrPath: "/tmp/err.log",
  pathEnv: "/usr/bin:/bin",
};

test("XML の特殊文字を逃がし、plutil で読める", async () => {
  const xml = renderJobPlist(input);
  assert.match(xml, /\/opt\/a &amp; b\/cli\.js/);
  const t = await tempHome();
  try {
    const file = path.join(t.home, "x.plist");
    await fs.writeFile(file, xml);
    execFileSync("/usr/bin/plutil", ["-lint", file]);
    const json = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", file], { encoding: "utf8" }));
    assert.deepEqual(json.StartCalendarInterval, { Hour: 9, Minute: 0 });
    assert.equal(json.RunAtLoad, false);
    assert.deepEqual(json.ProgramArguments, input.programArguments);
  } finally {
    await t.cleanup();
  }
});

test("複数の予約時刻は配列になる", async () => {
  const xml = renderJobPlist({ ...input, calendars: [{ Minute: 0 }, { Minute: 30 }] });
  assert.match(xml, /<key>StartCalendarInterval<\/key>\n  <array>/);
});
