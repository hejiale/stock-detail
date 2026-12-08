/**
 * Agent 关键词路由
 *
 * 前端不再让用户手选 Agent，这里根据「这一句话 + 当前页面」自动判断：
 *   1. 命中产业链 / 供应链 / 卡脖子 → 卡脖子选股 Agent
 *   2. 命中自选 / 持仓 / 仓位 / 组合 → 自选分析 Agent
 *   3. 在自选页且没有指定个股或基金 → 自选分析 Agent
 *   4. 其余 → 通用投研助手
 */

/** 产业链 / 瓶颈类问题：交给卡脖子选股框架 */
export const CHOKEPOINT_INTENT_RE =
  /卡脖子|卡脖子环节|供应链|产业链|瓶颈|国产替代|进口替代|断供|被卡|上游环节|哪一环|六步法|环节梳理/;

/** 自选 / 持仓类问题：需要附加浏览器本地自选数据 */
export const WATCHLIST_INTENT_RE =
  /自选|持仓|仓位|组合|重仓|我的.{0,8}(股票|基金|组合|仓位)/;

/**
 * @param {{ text?: string, page?: string, hasAssetContext?: boolean }} input
 * @returns {"general"|"watchlist"|"chokepoint"}
 */
export function routeAgent({ text = "", page = "", hasAssetContext = false } = {}) {
  const question = String(text || "");

  if (CHOKEPOINT_INTENT_RE.test(question)) return "chokepoint";
  if (WATCHLIST_INTENT_RE.test(question)) return "watchlist";

  const onWatchPage = String(page || "").startsWith("watch:");
  if (onWatchPage && !hasAssetContext) return "watchlist";

  return "general";
}