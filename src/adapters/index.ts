import type { AgentName } from "./names.js";
import type { AgentAdapter } from "./types.js";
import { claudeAdapter } from "./claude.js";

/**
 * エージェントの名前とアダプタの対応。AGENT_NAMES のどれかが欠けていると、ここでビルドが失敗する。
 * キーとアダプタの name が食い違っても失敗する。
 */
export type AdapterRegistry = { readonly [K in AgentName]: AgentAdapter<K, any> };

export const adapters = {
  claude: claudeAdapter,
} as const satisfies AdapterRegistry;
