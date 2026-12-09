import assert from "node:assert/strict";
import { test } from "node:test";
import { checkDue, latestOccurrence, nextOccurrence, toLaunchdCalendars } from "./schedule.js";
import { JobFile, Schedule } from "./schema.js";
import { local } from "./testutil.js";
import { toIsoWithOffset } from "./time.js";

test("一回きりの予約は、このマシンの時間帯の月・日・時・分になる", () => {
  const at = toIsoWithOffset(local(2030, 3, 4, 9, 5));
  assert.deepEqual(toLaunchdCalendars({ once: at }), [{ Month: 3, Day: 4, Hour: 9, Minute: 5 }]);
});

test("繰り返しの予約は、指定したキーだけを持つ", () => {
  assert.deepEqual(toLaunchdCalendars({ calendar: [{ weekday: 1, hour: 9, minute: 0 }, { minute: 30 }] }), [
    { Weekday: 1, Hour: 9, Minute: 0 },
    { Minute: 30 },
  ]);
});

test("スキーマ：minute のない繰り返しは拒否する（launchd では毎分になるため）", () => {
  assert.equal(Schedule.safeParse({ calendar: [{ hour: 9 }] }).success, false);
});

test("スキーマ：day と weekday の同時指定は拒否する", () => {
  assert.equal(Schedule.safeParse({ calendar: [{ day: 1, weekday: 1, minute: 0 }] }).success, false);
});

test("スキーマ：once は時差付きで、秒が 0", () => {
  assert.equal(Schedule.safeParse({ once: "2030-03-04T09:05:00+09:00" }).success, true);
  assert.equal(Schedule.safeParse({ once: "2030-03-04T09:05:30+09:00" }).success, false);
  assert.equal(Schedule.safeParse({ once: "2030-03-04T09:05:00" }).success, false);
});

test("スキーマ：知らないキーと id の形を拒否する", () => {
  const base = { schemaVersion: 1, id: "a-b1", agent: "claude", prompt: "x", schedule: { calendar: [{ minute: 0 }] } };
  assert.equal(JobFile.safeParse(base).success, true);
  assert.equal(JobFile.safeParse({ ...base, extra: 1 }).success, false);
  assert.equal(JobFile.safeParse({ ...base, id: "A_b" }).success, false);
  assert.equal(JobFile.safeParse({ ...base, agent: "other" }).success, false);
  assert.equal(JobFile.safeParse({ ...base, schemaVersion: 2 }).success, false);
});

test("繰り返しの直近と次の予約時刻", () => {
  const s = { calendar: [{ hour: 9, minute: 0 }] };
  const now = local(2030, 3, 4, 10, 30);
  assert.deepEqual(latestOccurrence(s, now), local(2030, 3, 4, 9, 0));
  assert.deepEqual(nextOccurrence(s, now), local(2030, 3, 5, 9, 0));
});

test("曜日の 7 は日曜として扱う", () => {
  // 2030-03-03 は日曜
  const s = { calendar: [{ weekday: 7, hour: 8, minute: 0 }] };
  assert.deepEqual(latestOccurrence(s, local(2030, 3, 4, 0, 0)), local(2030, 3, 3, 8, 0));
});

test("checkDue：時刻どおり・少し早い・遅れすぎ・まだ", () => {
  const s = { once: toIsoWithOffset(local(2030, 3, 4, 9, 0)) };
  assert.equal(checkDue(s, local(2030, 3, 4, 9, 0, 1), 10).kind, "due");
  assert.equal(checkDue(s, local(2030, 3, 4, 8, 59, 30), 10).kind, "due");
  assert.equal(checkDue(s, local(2030, 3, 4, 9, 10, 0), 10).kind, "due");
  assert.equal(checkDue(s, local(2030, 3, 4, 9, 10, 1), 10).kind, "too_late");
  assert.equal(checkDue(s, local(2029, 3, 4, 9, 0), 10).kind, "not_yet");
});
