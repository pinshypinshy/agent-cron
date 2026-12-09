/** 時差付きの ISO 8601（例：2026-01-15T09:12:30+09:00）。取り決めの時刻の形式 */
export function toIsoWithOffset(date: Date): string {
  const pad = (n: number, width = 2) => String(Math.trunc(Math.abs(n))).padStart(width, "0");
  const offsetMin = -date.getTimezoneOffset();
  const sign = offsetMin >= 0 ? "+" : "-";
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(offsetMin / 60)}:${pad(offsetMin % 60)}`
  );
}

/** ファイル名に使える形（コロンを除く） */
export function toFileSafeStamp(date: Date): string {
  return toIsoWithOffset(date).replaceAll(":", "");
}

export function floorToMinute(date: Date): Date {
  const d = new Date(date.getTime());
  d.setSeconds(0, 0);
  return d;
}
