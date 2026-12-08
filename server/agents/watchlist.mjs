/**
 * 自选分析 Agent
 *
 * 负责：把浏览器 localStorage 里的自选股 / 自选基金整理成结构化文本，
 * 并在系统提示词里约束模型只能基于这批数据做集中度和风险分析。
 */

import {
  cleanText,
  formatNumber,
  formatPercent,
  numberOrNull
} from "../text-utils.mjs";

export const MAX_WATCH_ITEMS = 50;

export const WATCHLIST_PROMPT = [
  "你是「西方财富 · 行情工作台」的自选分析 Agent。用户会把本机保存的自选股和自选基金数据交给你分析。",
  "分析要求：",
  "1. 先给总体结论，再从市场 / 资产分布、集中度、结构分化、风险点四个角度用「·」列点说明。",
  "2. 股票分析：按市场（A股 / 美股 / 港股 / 日股 / 韩股）统计分布，结合名称与标签判断行业 / 风格集中度；没有持仓金额时不要虚构权重，只能用数量与涨跌描述。",
  "3. 基金分析：结合基金名称、代码、净值和日涨跌幅推断大致类型；无法确认类型时明确说明。指出股票与基金可能的重叠方向，但不要编造持仓。",
  "4. 给出 2-5 条可执行的观察或整理建议，例如降低集中度、补充防御资产、建立复盘清单，不直接给出买卖指令。",
  "5. 只使用提供的自选数据与公开常识；行情、涨跌幅、净值缺失时明确说明，禁止编造价格、净值、行业或持仓数据。",
  "6. 回答控制在 500 字以内，纯文本；不要使用 Markdown 标题、表格、代码块、链接或 1./2./3. 编号列表，统一用「·」列点。",
  "7. 如果自选数据为空，提示用户先到「自选个股 / 自选基金」添加标的。"
].join("\n");

function normalizeStockItem(item) {
  if (!item || typeof item !== "object") return null;
  const code = cleanText(item.code, 20);
  if (!code) return null;
  return {
    code,
    name: cleanText(item.name, 60) || code,
    market: cleanText(item.market, 12) || "未知",
    price: numberOrNull(item.price),
    changePercent: numberOrNull(item.changePercent),
    tag: cleanText(item.tag, 20),
    watchedAt: cleanText(item.watchedAt, 40)
  };
}

function normalizeFundItem(item) {
  if (!item || typeof item !== "object") return null;
  const code = cleanText(item.code, 20);
  if (!code) return null;
  return {
    code,
    name: cleanText(item.name, 60) || code,
    nav: numberOrNull(item.nav),
    dayChangePercent: numberOrNull(item.dayChangePercent),
    date: cleanText(item.date, 20),
    watchedAt: cleanText(item.watchedAt, 40)
  };
}

export function normalizeWatchlist(input) {
  if (!input || typeof input !== "object") return null;
  return {
    updatedAt: cleanText(input.updatedAt, 40),
    truncated: input.truncated === true,
    stocks: Array.isArray(input.stocks)
      ? input.stocks
          .slice(0, MAX_WATCH_ITEMS)
          .map(normalizeStockItem)
          .filter(Boolean)
      : [],
    funds: Array.isArray(input.funds)
      ? input.funds
          .slice(0, MAX_WATCH_ITEMS)
          .map(normalizeFundItem)
          .filter(Boolean)
      : []
  };
}

export function formatWatchlist(watchlist) {
  if (!watchlist) {
    return "【本地自选数据】用户未提供。若用户要求分析自选，请提示需要先在页面加载本地自选数据。";
  }

  const stocks = watchlist.stocks || [];
  const funds = watchlist.funds || [];
  if (!stocks.length && !funds.length) {
    return "【本地自选数据】当前为空。请提示用户先到「自选个股 / 自选基金」添加标的，再进行分析。";
  }

  const lines = [
    "【本地自选数据】",
    `数据更新时间：${watchlist.updatedAt || "未知"}`
  ];

  if (stocks.length) {
    const marketCounts = new Map();
    stocks.forEach((item) => {
      marketCounts.set(item.market, (marketCounts.get(item.market) || 0) + 1);
    });
    const marketText = [...marketCounts]
      .map(([market, count]) => `${market} ${count} 只`)
      .join("、");
    lines.push(
      `自选股共 ${stocks.length} 只${marketText ? `（${marketText}）` : ""}：`
    );
    stocks.forEach((item) => {
      const tag = item.tag ? `，标签：${item.tag}` : "";
      const watched = item.watchedAt
        ? `，加入时间：${item.watchedAt.slice(0, 10)}`
        : "";
      lines.push(
        `· [${item.market}] ${item.name}（${item.code}）：价格 ${formatNumber(
          item.price
        )}，涨跌幅 ${formatPercent(item.changePercent)}${tag}${watched}`
      );
    });
  }

  if (funds.length) {
    lines.push(`自选基金共 ${funds.length} 只：`);
    funds.forEach((item) => {
      const date = item.date ? `，净值日期 ${item.date.slice(0, 10)}` : "";
      lines.push(
        `· ${item.name}（${item.code}）：净值 ${formatNumber(
          item.nav,
          4
        )}，日涨跌幅 ${formatPercent(item.dayChangePercent)}${date}`
      );
    });
  }

  if (watchlist.truncated) {
    lines.push("说明：自选数量较多，以上仅展示前 50 只。");
  }
  lines.push(
    "说明：以上价格、涨跌幅和净值来自用户浏览器页面拉取的行情快照，可能延迟或缺失；用户未提供的行业、仓位和持仓金额一律不得虚构。"
  );
  return lines.join("\n");
}

export const WATCHLIST_AGENT = {
  id: "watchlist",
  label: "自选分析",
  prompt: WATCHLIST_PROMPT
};