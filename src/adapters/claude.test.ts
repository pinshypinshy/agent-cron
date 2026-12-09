import assert from "node:assert/strict";
import { test } from "node:test";
import { pathsFor } from "../paths.js";
import { AppConfig, JobFile } from "../schema.js";
import { TEST_DEVICE_ID, TEST_USER } from "../testutil.js";
import { CHROME_TOOLS, ClaudeOptions, claudeAdapter, interpretClaudeResult } from "./claude.js";
import type { ProcessResult } from "./types.js";

const home = "/tmp/fake-home";
const paths = pathsFor(home, TEST_USER);
const job = JobFile.parse({
  schemaVersion: 1,
  id: "sample",
  agent: "claude",
  prompt: "--これはプロンプト",
  schedule: { calendar: [{ minute: 0 }] },
});
const config = AppConfig.parse({ schemaVersion: 1, claude: { chromeDeviceId: TEST_DEVICE_ID } });

function ctx(options: unknown = {}, cfg = config) {
  return { job, options: ClaudeOptions.parse(options), config: cfg, paths, home };
}

test("プロンプトは -- のあとに置く（--allowedTools が値を複数取るため）", () => {
  const inv = claudeAdapter.buildInvocation(ctx());
  const i = inv.args.indexOf("--");
  assert.ok(i > inv.args.indexOf("--allowedTools"));
  assert.deepEqual(inv.args.slice(i), ["--", job.prompt]);
  assert.equal(inv.command, "/tmp/fake-home/.local/bin/claude");
});

test("確認が要る操作は拒否させ、結果は --json-schema で受け取る", () => {
  const { args } = claudeAdapter.buildInvocation(ctx());
  assert.deepEqual(args.slice(args.indexOf("--permission-prompts"), args.indexOf("--permission-prompts") + 2), [
    "--permission-prompts",
    "none",
  ]);
  assert.ok(args.includes("--json-schema"));
  assert.ok(!args.includes("--permission-mode"));
});

test("Chrome を使う予約：読み取り系を含むツールを許可し、deviceId をシステムプロンプトに入れる", () => {
  const { args } = claudeAdapter.buildInvocation(ctx({ allowedTools: ["mcp__x__y"] }));
  const tools = args[args.indexOf("--allowedTools") + 1]!.split(",");
  for (const t of CHROME_TOOLS) assert.ok(tools.includes(t), t);
  assert.ok(tools.includes("mcp__claude-in-chrome__read_page"));
  assert.ok(!tools.includes("mcp__claude-in-chrome__javascript_tool"));
  assert.ok(tools.includes("mcp__x__y"));
  assert.ok(args.includes("--chrome"));
  assert.match(args[args.indexOf("--append-system-prompt") + 1]!, new RegExp(TEST_DEVICE_ID));
});

test("Chrome を使わない予約は --no-chrome で、Chrome のツールを許可しない", () => {
  const { args } = claudeAdapter.buildInvocation(ctx({ chrome: false }));
  assert.ok(args.includes("--no-chrome"));
  assert.ok(!args[args.indexOf("--allowedTools") + 1]!.includes("claude-in-chrome"));
});

test("Chrome を使う予約で deviceId がなければ、準備ができていない", () => {
  const noDevice = AppConfig.parse({ schemaVersion: 1 });
  assert.match(claudeAdapter.checkReady(ctx({}, noDevice)) ?? "", /chromeDeviceId/);
  assert.equal(claudeAdapter.checkReady(ctx({ chrome: false }, noDevice)), null);
});

function pr(stdout: unknown, extra: Partial<ProcessResult> = {}): ProcessResult {
  return {
    exitCode: 0,
    signal: null,
    timedOut: false,
    stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
    stderr: "",
    ...extra,
  };
}

const ok = { type: "result", subtype: "success", is_error: false, permission_denials: [] };

test("結果：構造化された outcome をそのまま使う", () => {
  for (const outcome of ["succeeded", "failed", "stopped_logged_out", "stopped_unexpected"] as const) {
    const r = interpretClaudeResult(pr({ ...ok, structured_output: { outcome, summary: "まとめ" } }));
    assert.deepEqual(r, { status: outcome, summary: "まとめ" });
  }
});

test("結果：structured_output がない・is_error・読めない・時間切れは failed", () => {
  assert.equal(interpretClaudeResult(pr(ok)).status, "failed");
  assert.equal(
    interpretClaudeResult(pr({ ...ok, is_error: true, structured_output: { outcome: "succeeded", summary: "x" } })).status,
    "failed",
  );
  assert.equal(interpretClaudeResult(pr("not json", { exitCode: 1, stderr: "boom" })).status, "failed");
  assert.equal(interpretClaudeResult(pr("", { timedOut: true })).status, "failed");
});

test("結果：拒否されたツールは、終了コード 0 でもまとめに書き添える", () => {
  const r = interpretClaudeResult(
    pr({
      ...ok,
      structured_output: { outcome: "succeeded", summary: "終わった" },
      permission_denials: [{ tool_name: "mcp__claude-in-chrome__javascript_tool" }],
    }),
  );
  assert.equal(r.status, "succeeded");
  assert.match(r.summary, /javascript_tool/);
});
