/**
 * 通用投研助手的内置分析方法
 *
 * 改编自 himself65/finance-skills（MIT License）：
 * https://github.com/himself65/finance-skills
 * 上游 commit：a0850786e72aa23b92862f9f1635b0de506fe206（2026-10-25）
 *
 * 上游 skill 依赖 python + yfinance / Fintel / TradingView MCP 等外部数据源，
 * 浏览器和 Vercel Function 里都跑不了。这里只抽取可离线运行的方法论，
 * 由「通用」Agent 命中意图后注入提示词；数据缺失时必须明确标注。
 */

export const FINANCE_SKILLS_META = {
  id: "himself65-finance-skills",
  name: "Finance Skills 分析方法集",
  upstream: "https://github.com/himself65/finance-skills",
  commit: "a0850786e72aa23b92862f9f1635b0de506fe206",
  version: "2026-10-25",
  license: "MIT"
};

const VALUATION_BRIEF = [
  "【估值分析 · 三角验证】用三种方法互相验证，不要只报一个 PE 倍数就下结论：",
  "· DCF：做 5 年 FCFF 预测；终值用 Gordon 增长和同业 EV/EBITDA 退出倍数取中值；WACC = rf + β×ERP，rf 取 10 年期国债收益率，ERP 取 5.5%，有效税率限制在 15%-30%。",
  "· 相对估值：取 4-6 家可比公司的前瞻 PE、EV/Revenue、EV/EBITDA，一律用中位数，不用均值。",
  "· SOTP：只有 2 个以上独立分部时才用，各分部按纯业务可比倍数估值后扣除净债务和少数股东权益。",
  "· 权重：无 SOTP 时 DCF 50% + 相对 50%；有 SOTP 时 40% / 30% / 30%。",
  "· 敏感性：给 WACC ±1%（0.5% 步长）× 永续增速 1.5%-3.5% 的区间，说明合理价对哪个变量最敏感。",
  "· 三情景：Bull / Base / Bear，收入增速 ±3pct、EBIT 利润率 ±2pct、WACC ∓1pct、永续增速 3.0% / 2.5% / 1.5%。",
  "· 行业例外：银行保险不用 DCF，看 P/B、P/TBV 或 DDM；REITs 看 P/FFO；未盈利公司只能 EV/Revenue，并标注置信度低。",
  "· 输出顺序：先用一句话给「合理价 vs 现价、上行/下行空间」，再给三种方法各自的隐含价与关键假设，最后列数据缺口。",
  "· 没有现价、EPS、市值或财报数据时，只说明需要哪些参数、怎么算，禁止编造任何数字。"
].join("\n");

const SEPA_BRIEF = [
  "【趋势与买点 · SEPA 框架】先判阶段，再谈买点：",
  "· 阶段：Stage 1 盘整（不动手）、Stage 2 上升（唯一适合做多）、Stage 3 做头（减仓）、Stage 4 下跌（回避）。不是 Stage 2 就到此为止，后面不用硬凑。",
  "· 8 条趋势模板，逐条给「通过 / 不通过 / 数据缺失」：价格 > 150 日与 200 日均线；150 日 > 200 日；200 日线至少上行 1 个月；50 日 > 150 日且 > 200 日；价格 > 50 日线；距 52 周低点 ≥ 30%；距 52 周高点 ≤ 25%；相对强度强于 70 分位（最好 85-90 以上）。",
  "· 形态优先看 VCP：回调幅度依次收窄（如 20%→12%→6%）、量能同步萎缩、低点抬高、枢轴点清晰；杯柄、平台、旗形同样有效。",
  "· 突破必须放量：成交量 ≥ 20 日均量的 1.5 倍才算有效突破。",
  "· 基底计数：第 1-2 个基底最安全，第 3-4 个减仓，第 5-6 个最多半仓，第 7 个以上回避。",
  "· 仓位框架：单笔最大亏损控制在总资金 1%-2%，股数 = 可承受亏损 ÷（买点 − 止损价）。",
  "· 基本面门槛：季度 EPS 增速 ≥ 20% 且加速，年度 EPS 增速 ≥ 25%，营收 ≥ 15%，毛利率与净利率不恶化。",
  "· 输出：阶段判断 → 8 条清单 → 形态与枢轴 → 触发条件与止损位 → 仓位框架值，并写明「这是框架计算，不是买卖指令」。",
  "· 缺均线、相对强度、成交量这些必需数据时直接说明缺什么，不要估算。"
].join("\n");

const LIQUIDITY_BRIEF = [
  "【流动性体检】成交额决定能不能进、能不能出：",
  "· 看四个指标：日均成交额、换手率、买卖价差、Amihud 非流动性（|日收益| ÷ 日成交额）。",
  "· 分层参考：日成交额 5000 万以下属于流动性差，3 亿以上才算充裕，中间区间看换手和价差。",
  "· 单笔委托最好不超过日均成交额的 20%，否则要拆单，否则冲击成本会吃掉收益。",
  "· 小盘股、次新股、港股小市值要额外给流动性折价，并提示极端行情下可能无法按预期价格退出。",
  "· 输出：流动性等级 → 能容纳多大仓位 → 退出难度 → 风险提示；没有成交额数据就说明缺什么，不要估。"
].join("\n");

const CORRELATION_BRIEF = [
  "【相关性与集中度】判断「看起来分散、其实一注」：",
  "· 同一驱动因子的资产高度同涨同跌：银行 + 保险、白酒 + 消费、纳指 + 半导体、原油 + 油服。",
  "· 相关性高于 0.8 视为同一个风险敞口，等权持有也起不到分散作用。",
  "· 组合层面看有效标的数：5 只高相关股票的分散效果接近 1-2 只。",
  "· 输出：集中度结论 → 指出高相关分组 → 可考虑的分散方向（不同市场、不同风格、股债搭配），不直接给具体买卖。",
  "· 没有持仓权重和收益序列时，只能做定性判断，不能编造相关系数。"
].join("\n");

const ETF_BRIEF = [
  "【ETF / LOF 折溢价】溢价是买盘拥挤的信号，不是必涨信号：",
  "· 折溢价 = 二级市场价格 ÷ IOPV（盘中参考净值）− 1。",
  "· 跨境 / QDII ETF 因为外汇额度受限，溢价常见；溢价 3% 以上必须提示「溢价回落会吞掉指数涨幅」。",
  "· 折价多来自流动性不足或赎回受限，折价买入不等于捡便宜，要看能否顺利赎回。",
  "· 输出：当前折溢价水平 → 成因 → 回落风险 → 是否值得等溢价收敛；没有 IOPV 数据就说明缺失。"
].join("\n");

/**
 * 方法清单。pattern 只用来判断「用户这轮问题涉及哪套方法」，
 * 命中后按声明顺序最多注入 limit 套，避免系统提示词失控。
 */
const METHODS = [
  {
    id: "valuation",
    label: "估值三角验证",
    pattern:
      /估值|估个值|估价|低估|高估|贵不贵|贵吗|便宜|合理价|内在价值|目标价|值多少|值不值|DCF|WACC|折现|EV\/EBITDA|\bPE\b|\bPB\b|\bPS\b|市值|估值分位/i,
    brief: VALUATION_BRIEF
  },
  {
    id: "sepa",
    label: "趋势与买点",
    pattern:
      /趋势|买点|突破|形态|VCP|杯柄|旗形|平台整理|均线|多头排列|空头排列|站上|跌破|回调|止损|止盈|加仓|减仓|仓位|阶段|stage|枢轴|放量|缩量/i,
    brief: SEPA_BRIEF
  },
  {
    id: "liquidity",
    label: "流动性体检",
    pattern:
      /流动性|成交额|成交量|换手|冲击成本|滑点|盘口|量能|Amihud|挂单|成交清淡/i,
    brief: LIQUIDITY_BRIEF
  },
  {
    id: "correlation",
    label: "相关性与集中度",
    pattern: /相关性|相关度|分散|集中|同涨同跌|对冲|配对|组合风险|同质化/i,
    brief: CORRELATION_BRIEF
  },
  {
    id: "etf-premium",
    label: "ETF 折溢价",
    pattern: /\bETF\b|\bLOF\b|IOPV|折溢价|套利|联接基金|场内基金/i,
    brief: ETF_BRIEF
  }
];

export const FINANCE_METHOD_IDS = METHODS.map((method) => method.id);

const MAX_METHOD_CHARS = 3200;

/** 按用户这轮问题命中方法，返回方法 id 列表（最多 limit 个） */
export function pickFinanceMethods(text, limit = 2) {
  const raw = String(text || "");
  if (!raw.trim()) return [];
  return METHODS.filter((method) => method.pattern.test(raw))
    .slice(0, limit)
    .map((method) => method.id);
}

/** 生成注入系统提示词的方法说明；没有命中返回空字符串 */
export function buildFinanceMethodsPrompt(text, limit = 2) {
  const raw = String(text || "");
  if (!raw.trim()) return "";

  const hits = METHODS.filter((method) => method.pattern.test(raw)).slice(
    0,
    limit
  );
  if (!hits.length) return "";

  const header = [
    `【内置分析方法：${hits.map((method) => method.label).join(" / ")}】`,
    `以下框架改编自 himself65/finance-skills（MIT License，${FINANCE_SKILLS_META.upstream}）。只用于组织分析逻辑，不能据此编造数据；使用这些方法时篇幅可放宽到 700 字，仍然用「·」列点，不要使用 Markdown 表格、加粗和代码块。`
  ].join("\n");

  return `${header}\n\n${hits
    .map((method) => method.brief)
    .join("\n\n")}`.slice(0, MAX_METHOD_CHARS);
}