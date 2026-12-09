import { execFile } from "node:child_process";

/** launchctl の操作。テストでは偽物に差し替える */
export interface Launchctl {
  bootstrap(plistPath: string): Promise<void>;
  /** 読み込まれていなくてもエラーにしない */
  bootout(label: string): Promise<void>;
  isLoaded(label: string): Promise<boolean>;
}

function run(args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve) => {
    execFile("/bin/launchctl", args, (err, _stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      resolve({ code, stderr: String(stderr) });
    });
  });
}

export function systemLaunchctl(): Launchctl {
  const domain = `gui/${process.getuid?.() ?? 0}`;
  return {
    async bootstrap(plistPath) {
      const r = await run(["bootstrap", domain, plistPath]);
      if (r.code !== 0) throw new Error(`launchctl bootstrap に失敗した（${r.code}）: ${r.stderr.trim()}`);
    },
    async bootout(label) {
      await run(["bootout", `${domain}/${label}`]);
    },
    async isLoaded(label) {
      return (await run(["print", `${domain}/${label}`])).code === 0;
    },
  };
}
