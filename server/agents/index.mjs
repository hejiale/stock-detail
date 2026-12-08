/**
 * Agent 注册表：统一入口
 *
 * 调用方只需要：
 *   resolveAgentId({ requested, text, page, hasAssetContext })
 *   buildSystemPrompt({ agentId, page, text, watchlist, dataBlock })
 */

import { GENERAL_AGENT, buildMethodBlock } from "./general.mjs";
import {
  WATCHLIST_AGENT,
  formatWatchlist,
  normalizeWatchlist
} from "./watchlist.mjs";
import { CHOKEPOINT_AGENT } from "./chokepoint.mjs";
import { buildDebateBlock } from "../skills/debate.mjs";
import { routeAgent, CHOKEPOINT_INTENT_RE, WATCHLIST_INTENT_RE } from "./router.mjs";

export { formatWatchlist, normalizeWatchlist };

export const AGENTS = [GENERAL_AGENT, WATCHLIST_AGENT, CHOKEPOINT_AGENT];
export const AGENT_IDS = new Set(AGENTS.map((agent) => agent.id));
export const DEFAULT_AGENT_ID = GENERAL_AGENT.id;

const AGENT_MAP = new Map(AGENTS.map((agent) => [agent.id, agent]));

export { CHOKEPOINT_INTENT_RE, WATCHLIST_INTENT_RE };

/** 页面展示用的 Agent 名称 */
export function agentLabel(id) {
  return AGENT_MAP.get(id)?.label || GENERAL_AGENT.label;
}

/**
 * 显式指定优先（兼容旧客户端），否则按关键词路由
 * @returns {"general"|"watchlist"|"chokepoint"}
 */
export function resolveAgentId({
  requested,
  text = "",
  page = "",
  hasAssetContext = false
} = {}) {
  const explicit = String(requested || "").trim();
  if (explicit && explicit !== "auto" && AGENT_IDS.has(explicit)) {
    return explicit;
  }
  return routeAgent({ text, page, hasAssetContext });
}

/**
 * 拼装系统提示词：Agent 人设 + 当前页面 + 服务端取到的行情 / 净值 + 自选数据 + 方法论
 */
export function buildSystemPrompt({
  agentId = DEFAULT_AGENT_ID,
  page = "",
  text = "",
  watchlist = null,
  dataBlock = "",
  clockBlock = ""
} = {}) {
  const agent = AGENT_MAP.get(agentId) || GENERAL_AGENT;
  const parts = [agent.prompt, `当前页面：${page || "未指定"}`];

  if (clockBlock) parts.push(clockBlock);
  if (dataBlock) parts.push(dataBlock);

  if (agent.id === "general" || agent.id === "watchlist") {
    const methodBlock = buildMethodBlock(text);
    if (methodBlock) parts.push(methodBlock);

    const debateBlock = buildDebateBlock(text);
    if (debateBlock) parts.push(debateBlock);
  }

  if (agent.id === "watchlist") {
    parts.push(formatWatchlist(watchlist));
  }

  return parts.join("\n\n");
}