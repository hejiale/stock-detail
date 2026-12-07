/**
 * AI 投研助手 · 前端展示数据与 Agent 定义
 *
 * 真实回复由本地 /api/ai/chat 直连大模型生成，不再使用本地 mock 规则。
 */

export const AI_MODEL_LABEL = "默认模型";

export const AI_AGENTS = [
  {
    id: "general",
    short: "通用",
    name: "通用投研助手",
    description: "解读行情、基金与资产配置"
  },
  {
    id: "watchlist",
    short: "自选分析",
    name: "自选分析 Agent",
    description: "关联本地自选股 / 基金，分析集中度与风险"
  }
];

export const AGENT_QUICK_PROMPTS = {
  general: [
    "今天 A 股怎么走？",
    "帮我看看自选股风险",
    "黄金现在还能追吗？",
    "基金定投怎么配置"
  ],
  watchlist: [
    "分析我的自选股风险",
    "我的自选行业集中吗？",
    "结合自选基金给配置建议",
    "自选里最该关注哪只？"
  ]
};

/** 兼容旧引用 */
export const QUICK_PROMPTS = AGENT_QUICK_PROMPTS.general;

/** 用户问题涉及本地自选 / 持仓时，自动附带自选数据 */
export const WATCHLIST_INTENT_RE = /自选|持仓|仓位|我的.{0,8}(股票|基金|组合)/;

/** 当前时间，形如 09:32 */
export function nowClock() {
  return new Date().toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });
}

/** 新会话的欢迎语 */
export function createWelcomeMessage(agent = "general", summary = null) {
  if (agent === "watchlist") {
    const stocks = Number(summary?.stocks) || 0;
    const funds = Number(summary?.funds) || 0;
    const hasData = stocks + funds > 0;
    return {
      id: `welcome-${Date.now()}`,
      role: "assistant",
      welcome: true,
      content: hasData
        ? `我是自选分析 Agent，已连接你本机保存的自选数据：${stocks} 只自选股、${funds} 只自选基金。\n\n可以让我：\n· 分析市场 / 行业集中度与波动风险\n· 结合自选基金看资产配置\n· 找出最需要跟踪的标的和风险点\n\n分析时会把自选代码和行情快照发送给模型。下面选一个问题，或直接输入。`
        : "我是自选分析 Agent。当前本地自选还是空的，先去左侧「自选个股 / 自选基金」添加标的，再回来让我做集中度和风险分析。",
      time: nowClock()
    };
  }

  return {
    id: `welcome-${Date.now()}`,
    role: "assistant",
    welcome: true,
    content:
      "你好，我是西方财富 AI 投研助手。\n\n可以帮你解读大盘与板块异动、梳理自选股风险、对比基金和定投计划。\n\n试试下面的问题，或直接输入你的疑问。",
    time: nowClock()
  };
}