/**
 * 予約できるエージェントの名前。ここに名前を足したら、adapters/index.ts にアダプタを足さないとビルドが失敗する。
 */
export const AGENT_NAMES = ["claude"] as const;
export type AgentName = (typeof AGENT_NAMES)[number];
