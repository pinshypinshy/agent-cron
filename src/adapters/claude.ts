import path from "node:path";
import { z } from "zod";
import { RUN_STATUSES } from "../schema.js";
import type { AgentAdapter, BuildContext, Invocation, ProcessResult, RunOutcome } from "./types.js";

const CHROME = "mcp__claude-in-chrome__";

/**
 * Chrome を使う予約で、いつも許可するツール。
 * 読み取り系を一通り入れる。足りないと、拒否されたことをモデルが別の原因と取り違える（docs/design.md の検証3）。
 * ページの中で任意のスクリプトを動かすもの（javascript_tool）、ファイルを送るもの（file_upload、upload_image）、
 * 通信やコンソールを読むもの、録画（gif_creator）は入れない。要る予約だけ options.allowedTools で足す。
 */
export const CHROME_TOOLS: readonly string[] = [
  "list_connected_browsers",
  "select_browser",
  "tabs_context_mcp",
  "tabs_create_mcp",
  "tabs_close_mcp",
  "navigate",
  "read_page",
  "get_page_text",
  "find",
  "computer",
  "form_input",
  "browser_batch",
].map((t) => CHROME + t);

/** 遅延読み込みのツールを呼ぶ前に、スキーマを読み込むのに使う */
const BASE_TOOLS: readonly string[] = ["ToolSearch"];

export const ClaudeOptions = z.strictObject({
  /** Chrome（Claude in Chrome）を使うか */
  chrome: z.boolean().default(true),
  /** いつも許可するツールに加えて許可するツール */
  allowedTools: z.array(z.string().min(1)).default([]),
  model: z.string().min(1).optional(),
  maxTurns: z.int().min(1).max(500).optional(),
});
export type ClaudeOptions = z.infer<typeof ClaudeOptions>;

/** --json-schema に渡す、作業の結果の形 */
export const OUTCOME_JSON_SCHEMA = {
  type: "object",
  properties: {
    outcome: { type: "string", enum: [...RUN_STATUSES] },
    summary: { type: "string" },
  },
  required: ["outcome", "summary"],
  additionalProperties: false,
} as const;

const StructuredOutcome = z.object({
  outcome: z.enum(RUN_STATUSES),
  summary: z.string(),
});

/** claude -p --output-format json の結果のうち、判定に使う部分 */
const ResultMessage = z.looseObject({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  permission_denials: z.array(z.looseObject({ tool_name: z.string() })).optional(),
});

export function systemPrompt(opts: { chrome: boolean; chromeDeviceId: string | undefined }): string {
  const lines = [
    "これは予約された無人の実行です。途中で質問したり、承認を求めたりはできません。",
    "",
    "必ず守ること：",
    "- ログイン、パスワードの入力、ワンタイムコードの入力はしない。ログイン画面やログインを求める画面が出たら、そこで作業をやめ、outcome を stopped_logged_out にする。",
    "- 指示と状況が違うとき（あるはずのボタンや選択肢がない、内容や金額が指示と違う、想定していない画面が出たなど）は、推測で進めず、そこで作業をやめ、outcome を stopped_unexpected にする。",
    "- 指示に具体的に書かれていない確定操作（送信、予約の確定、購入、削除など）はしない。",
    "- CAPTCHA や追加の本人確認は突破しようとしない。stopped_unexpected にする。",
    "- 作業がすべて終わったら outcome を succeeded、エラーなどで終われなかったら failed にする。",
    "- summary は通知にそのまま載る。何をして、どうなったかを1〜3文で書く。",
  ];
  if (opts.chrome) {
    lines.push(
      "",
      "Chrome の使い方：",
      `- ブラウザの操作を始める前に、select_browser で deviceId ${opts.chromeDeviceId ?? "(未設定)"} のブラウザを選ぶ。ほかのブラウザは選ばない。`,
      "- tabs_context_mcp（createIfEmpty: true）で自分用のタブを用意し、そのタブだけを使う。ほかのタブには触れない。",
      "- 作業が終わったら、自分が開いたタブを閉じる。",
    );
  }
  return lines.join("\n");
}

function firstLines(text: string, max = 3): string {
  return text.trim().split("\n").slice(0, max).join(" / ").slice(0, 500);
}

export function interpretClaudeResult(r: ProcessResult): RunOutcome {
  if (r.timedOut) {
    return { status: "failed", summary: "制限時間を過ぎたので止めた。" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(r.stdout);
  } catch {
    const why = firstLines(r.stderr) || `終了コード ${r.exitCode ?? "なし"}`;
    return { status: "failed", summary: `claude の出力を読めなかった（${why}）。` };
  }
  const msg = ResultMessage.safeParse(parsed);
  if (!msg.success) {
    return { status: "failed", summary: "claude の出力の形が想定と違った。" };
  }
  const m = msg.data;
  const denied = [...new Set((m.permission_denials ?? []).map((d) => d.tool_name))];
  const deniedNote = denied.length > 0 ? `（許可していないため拒否されたツール：${denied.join("、")}）` : "";

  // 公式ドキュメント（headless）：有効な構造化出力がなければ structured_output は付かない
  const so = StructuredOutcome.safeParse(m.structured_output);
  if (m.is_error || !so.success) {
    const detail = m.is_error ? `エラー（${m.subtype}）` : `結果の形式で返されなかった（${m.subtype}）`;
    return { status: "failed", summary: `claude が${detail}。${deniedNote}` };
  }
  return { status: so.data.outcome, summary: so.data.summary + deniedNote };
}

function claudeCommand(ctx: BuildContext<ClaudeOptions>): string {
  return ctx.config.claude.command ?? path.join(ctx.home, ".local", "bin", "claude");
}

export const claudeAdapter: AgentAdapter<"claude", ClaudeOptions> = {
  name: "claude",
  optionsSchema: ClaudeOptions,

  checkReady(ctx) {
    if (ctx.options.chrome && !ctx.config.claude.chromeDeviceId) {
      return "Chrome を使う予約には、config.json の claude.chromeDeviceId が必要";
    }
    return null;
  },

  buildInvocation(ctx): Invocation {
    const { options } = ctx;
    const tools = [...BASE_TOOLS, ...(options.chrome ? CHROME_TOOLS : []), ...options.allowedTools];
    const args: string[] = [
      "-p",
      "--output-format",
      "json",
      // 確認が要る操作は、誰にも聞かずに拒否する（claude --help の --permission-prompts）
      "--permission-prompts",
      "none",
      "--json-schema",
      JSON.stringify(OUTCOME_JSON_SCHEMA),
      "--append-system-prompt",
      systemPrompt({ chrome: options.chrome, chromeDeviceId: ctx.config.claude.chromeDeviceId }),
      "--allowedTools",
      [...new Set(tools)].join(","),
      options.chrome ? "--chrome" : "--no-chrome",
    ];
    if (options.model) args.push("--model", options.model);
    if (options.maxTurns) args.push("--max-turns", String(options.maxTurns));
    // --allowedTools は値を複数取るので、プロンプトの前に -- が要る（docs/design.md の検証1）
    args.push("--", ctx.job.prompt);
    return { command: claudeCommand(ctx), args, cwd: ctx.paths.stateDir };
  },

  interpretResult: interpretClaudeResult,
};
