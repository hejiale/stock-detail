/**
 * 行情上下文：在调用模型之前，把「用户问的那个标的」的真实数据取回来
 *
 * - 个股：server/market-data.mjs（日 K）
 * - 基金：server/fund-data.mjs（净值）
 *
 * 返回的 block 会注入系统提示词，marketData 会回给前端做标签展示。
 */

import { getStockTrendContext, needsMarketData } from "./market-data.mjs";
import {
  getFundTrendContext,
  looksLikeFundCode,
  needsFundData
} from "./fund-data.mjs";
import { buildTechScoreBlock, needsTechScore } from "./indicators.mjs";

function logError(kind, error) {
  console.error(
    `[ai-chat] ${kind}拉取失败:`,
    String(error?.message || error).replace(/\s+/g, " ").slice(0, 120)
  );
}

function stockPayload(stock, summary, source) {
  return {
    kind: "stock",
    code: stock.code,
    name: stock.name,
    market: stock.market,
    days: summary.days,
    from: summary.from,
    to: summary.to,
    changePct: summary.changePct,
    source
  };
}

function fundPayload(fund, summary, sparse) {
  return {
    kind: "fund",
    code: fund.code,
    name: fund.name,
    days: summary.days,
    sparse: sparse === true,
    from: summary.from,
    to: summary.to,
    changePct: summary.changePct,
    source: "基金净值"
  };
}

const EMPTY = { block: "", marketData: null, lastBarDate: "" };

/**
 * @param {object} input
 * @param {object|null} input.stockInput   前端带来的当前个股
 * @param {object|null} input.fundInput    前端带来的当前基金
 * @param {string} input.text              用户这轮的问题
 * @returns {Promise<{ block: string, marketData: object|null, lastBarDate: string }>}
 */
export async function resolveDataContext({ stockInput, fundInput, text }) {
  const question = String(text || "");
  let block = "";
  let marketData = null;
  let lastBarDate = "";

  const runFund = async () => {
    try {
      const ctx = await getFundTrendContext({
        fund: fundInput,
        text: question
      });
      if (!ctx) return false;
      block = ctx.block;
      marketData = fundPayload(ctx.fund, ctx.summary, ctx.sparse);
      lastBarDate = ctx.summary.to;
      return true;
    } catch (error) {
      logError("基金净值", error);
      return false;
    }
  };

  const runStock = async () => {
    try {
      // 技术面评分卡需要 MA60 与 MACD，顺带把窗口拉到 120 根
      const withTech = needsTechScore(question);
      const ctx = await getStockTrendContext({
        stock: stockInput,
        text: question,
        minDays: withTech ? 120 : 0
      });
      if (!ctx) return false;
      block = withTech
        ? `${ctx.block}\n\n${buildTechScoreBlock(ctx.stock, ctx.rows)}`
        : ctx.block;
      marketData = stockPayload(ctx.stock, ctx.summary, ctx.source);
      lastBarDate = ctx.summary.to;
      return true;
    } catch (error) {
      logError("个股行情", error);
      return false;
    }
  };

  // 基金关键词优先走净值；否则先按个股处理，再回退到基金（例如只给 6 位代码）
  const fundFirst =
    !!fundInput || needsFundData(question) || looksLikeFundCode(question);

  if (fundFirst) await runFund();
  if (!block) await runStock();
  if (!block && !fundFirst) await runFund();

  if (!block && (stockInput || fundInput)) {
    if (!needsMarketData(question) && !needsFundData(question)) return EMPTY;
    block = fundInput
      ? `【行情数据】服务端尝试拉取 ${fundInput.name || fundInput.code}（${fundInput.code}）的净值失败，本轮没有真实数据可用。请明确告诉用户“这次没取到数据”，不要凭印象编造净值与涨跌。`
      : `【行情数据】服务端尝试拉取 ${stockInput.name || stockInput.code}（${stockInput.code}）的日 K 失败，本轮没有真实行情可用。请明确告诉用户“这次没取到数据”，不要凭印象编造价格、涨跌和均线。`;
  }

  return { block, marketData, lastBarDate };
}