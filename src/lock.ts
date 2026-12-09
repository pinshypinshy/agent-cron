import fs from "node:fs/promises";
import path from "node:path";

/**
 * 予約を1件ずつ実行するためのロック（Chrome が1つなので、同時に動かさない）。
 * ロックファイルに pid を書く。持ち主のプロセスがもういなければ、古いロックとして取り直す。
 */
export interface Lock {
  release(): Promise<void>;
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function tryAcquire(file: string): Promise<Lock | null> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  try {
    const h = await fs.open(file, "wx");
    await h.writeFile(String(process.pid));
    await h.close();
    return { release: () => fs.rm(file, { force: true }) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  const owner = Number.parseInt(await fs.readFile(file, "utf8").catch(() => ""), 10);
  if (Number.isInteger(owner) && owner > 0 && isAlive(owner)) return null;
  // 古いロック。消してから1回だけ取り直す（ほかのプロセスと競ったら、相手が取る）
  await fs.rm(file, { force: true });
  try {
    const h = await fs.open(file, "wx");
    await h.writeFile(String(process.pid));
    await h.close();
    return { release: () => fs.rm(file, { force: true }) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "EEXIST") return null;
    throw e;
  }
}

/** deadline まで待ってロックを取る。取れなければ null。now は予約時刻の判定と同じ時計を渡す */
export async function acquireLock(
  file: string,
  deadline: Date,
  now: () => Date,
  pollMs = 5000,
): Promise<Lock | null> {
  for (;;) {
    const lock = await tryAcquire(file);
    if (lock) return lock;
    if (now().getTime() + pollMs > deadline.getTime()) return null;
    await new Promise((r) => setTimeout(r, pollMs));
  }
}
