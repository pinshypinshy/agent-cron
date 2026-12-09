import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

/** 一時ファイルに書いてから置き換える（読み途中で壊れたファイルが見えないようにする） */
export async function writeFileAtomic(file: string, content: string, tmpDir = path.dirname(file)): Promise<void> {
  await fs.mkdir(tmpDir, { recursive: true });
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(tmpDir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  await fs.writeFile(tmp, content, { mode: 0o600 });
  try {
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.rm(tmp, { force: true });
    throw e;
  }
}

export async function readJsonFile(file: string): Promise<unknown> {
  return JSON.parse(await fs.readFile(file, "utf8")) as unknown;
}

export async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

export async function listFiles(dir: string, suffix: string): Promise<string[]> {
  try {
    const names = await fs.readdir(dir);
    return names.filter((n) => n.endsWith(suffix) && !n.startsWith(".")).sort();
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}
