import type { CalendarEntry, Schedule } from "./schema.js";
import { floorToMinute } from "./time.js";

/** launchd の StartCalendarInterval の1件（キーは launchd.plist(5) の名前） */
export interface LaunchdCalendar {
  Month?: number;
  Day?: number;
  Weekday?: number;
  Hour?: number;
  Minute: number;
}

/**
 * 予約を launchd の StartCalendarInterval に変換する。
 * 一回きりの予約は、年を指定できないので月・日・時・分で登録し、年は run が確かめる。
 * 時刻はこのマシンの時間帯で解釈する。
 */
export function toLaunchdCalendars(schedule: Schedule): LaunchdCalendar[] {
  if ("once" in schedule) {
    const d = new Date(schedule.once);
    return [{ Month: d.getMonth() + 1, Day: d.getDate(), Hour: d.getHours(), Minute: d.getMinutes() }];
  }
  return schedule.calendar.map((c) => {
    const out: LaunchdCalendar = { Minute: c.minute };
    if (c.month !== undefined) out.Month = c.month;
    if (c.day !== undefined) out.Day = c.day;
    if (c.weekday !== undefined) out.Weekday = c.weekday;
    if (c.hour !== undefined) out.Hour = c.hour;
    return out;
  });
}

export function matchesCalendar(c: CalendarEntry, d: Date): boolean {
  if (d.getMinutes() !== c.minute) return false;
  if (c.hour !== undefined && d.getHours() !== c.hour) return false;
  if (c.day !== undefined && d.getDate() !== c.day) return false;
  if (c.month !== undefined && d.getMonth() + 1 !== c.month) return false;
  if (c.weekday !== undefined && d.getDay() !== c.weekday % 7) return false;
  return true;
}

const MINUTE = 60_000;
/** 繰り返しの予約で、さかのぼって探す最大の範囲（月と日を指定した予約も見つかるよう1年強） */
const LOOKBACK_MINUTES = 367 * 24 * 60;

/** now 以前で、最も新しい予約時刻。見つからなければ null */
export function latestOccurrence(schedule: Schedule, now: Date): Date | null {
  if ("once" in schedule) {
    const at = new Date(schedule.once);
    return at.getTime() <= now.getTime() ? at : null;
  }
  let t = floorToMinute(now).getTime();
  for (let i = 0; i <= LOOKBACK_MINUTES; i++, t -= MINUTE) {
    const d = new Date(t);
    if (schedule.calendar.some((c) => matchesCalendar(c, d))) return d;
  }
  return null;
}

/** now より後で、最も早い予約時刻。一回きりで過ぎていれば null */
export function nextOccurrence(schedule: Schedule, now: Date): Date | null {
  if ("once" in schedule) {
    const at = new Date(schedule.once);
    return at.getTime() > now.getTime() ? at : null;
  }
  let t = floorToMinute(now).getTime() + MINUTE;
  for (let i = 0; i <= LOOKBACK_MINUTES; i++, t += MINUTE) {
    const d = new Date(t);
    if (schedule.calendar.some((c) => matchesCalendar(c, d))) return d;
  }
  return null;
}

export type DueCheck =
  | { readonly kind: "due"; readonly scheduledFor: Date }
  | { readonly kind: "too_late"; readonly scheduledFor: Date }
  /** 一回きりの予約で、まだ時刻になっていない（別の年の同じ日付で起動されたときなど） */
  | { readonly kind: "not_yet" };

/**
 * launchd に起動されたときに、今が予約の実行時刻かを判定する。
 * launchd はスリープ中に過ぎた予約を起きたときに起動する（launchd.plist(5)）ので、遅れが大きければ見送る。
 */
export function checkDue(schedule: Schedule, now: Date, maxDelayMinutes: number): DueCheck {
  // launchd は分の頭で起動するので、少し早く起動されても予約時刻とみなす
  const scheduled = latestOccurrence(schedule, new Date(now.getTime() + MINUTE));
  if (!scheduled) return { kind: "not_yet" };
  const delayMs = now.getTime() - scheduled.getTime();
  if (delayMs > maxDelayMinutes * MINUTE) return { kind: "too_late", scheduledFor: scheduled };
  return { kind: "due", scheduledFor: scheduled };
}
