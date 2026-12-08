/**
 * AI 投研助手 · 前端展示数据
 *
 * 真实回复由本地 /api/ai/chat 直连大模型生成。
 * Agent 不再由用户手选，改由后端按关键词自动路由（general / watchlist / chokepoint）。
 */

export const AI_MODEL_LABEL = "默认模型";

/** 后端返回的 agent id → 气泡上的展示名（仅用于标注，不参与选择） */
export const AGENT_LABELS = {
  general: "AI 助手",
  watchlist: "自选分析",
  chokepoint: "卡脖子选股"
};

/** 用户问题涉及本地自选 / 持仓时，自动附带自选数据 */
export const WATCHLIST_INTENT_RE = /自选|持仓|仓位|组合|重仓|我的.{0,8}(股票|基金|组合|仓位)/;

/** 当前时间，形如 09:32 */
export function nowClock() {
  return new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

/** 新会话的欢迎语（只有一个入口，不再区分 Agent 标签） */
export function createWelcomeMessage(summary = null) {
  const stocks = Number(summary?.stocks) || 0;
  const funds = Number(summary?.funds) || 0;
  const watchLine =
    stocks + funds > 0
      ? `\n· 自选分析：已读到本机 ${stocks} 只自选股、${funds} 只自选基金`
      : "\n· 自选分析：先在左侧添加自选，再问「我的自选股风险」";

  return {
    id: `welcome-${Date.now()}`,
    role: "assistant",
    welcome: true,
    content:
      "你好，我是西方财富 AI 投研助手。直接问就行，我会自动判断该用哪套分析：\n" +
      "· 个股走势 / 基金净值：说代码或名字，我会先取真实数据再分析\n" +
      "· 估值与买点：「这票贵不贵」「现在是不是买点」\n" +
      "· 产业链瓶颈：「军工板块的卡脖子环节」" +
      watchLine +
      "\n打开个股或基金详情后提问，会自动带上这只标的。",
    time: nowClock()
  };
}