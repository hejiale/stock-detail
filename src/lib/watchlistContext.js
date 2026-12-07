/**
 * 本地自选数据采集
 *
 * 自选股 / 自选基金保存在浏览器 localStorage，AI Agent 在发送问题前
 * 读取这部分数据，并尽量补齐最新价格、涨跌幅和净值，作为分析上下文。
 */

import { marketApi, watchApi, watchMetaOfType } from "./market";

const WATCH_TYPES = [1, 2, 3, 4, 5];
const MAX_ITEMS = 50;
const CACHE_TTL = 60 * 1000;
const QUOTE_TIMEOUT = 8000;

let cache = { at: 0, value: null };

function withTimeout(promise, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function asNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeFundCode(code) {
  const raw = String(code || "")
    .trim()
    .replace(/\D/g, "");
  if (!raw) return "";
  return raw.padStart(6, "0").slice(-6);
}

function uniqueFundRows(rows) {
  const seen = new Set();
  return (rows || []).filter((row) => {
    const code = normalizeFundCode(row?.code);
    if (!code || seen.has(code)) return false;
    seen.add(code);
    return true;
  });
}

function emptySummary() {
  return { stocks: 0, funds: 0, byType: {}, updatedAt: "" };
}

export function clearWatchlistContextCache() {
  cache = { at: 0, value: null };
}

/** 只统计本地自选数量，不请求行情 */
export async function getWatchlistSnapshot() {
  try {
    const api = watchApi();
    const lists = await Promise.all(
      WATCH_TYPES.map((type) => api.listWatchStocks(type).catch(() => []))
    );
    const funds = uniqueFundRows(api.getLocalFocusFunds());

    const byType = {};
    let stocks = 0;
    lists.forEach((rows, index) => {
      if (!rows.length) return;
      const label = watchMetaOfType(WATCH_TYPES[index]).label;
      stocks += rows.length;
      byType[label] = (byType[label] || 0) + rows.length;
    });

    return {
      stocks,
      funds: funds.length,
      byType,
      updatedAt: new Date().toISOString()
    };
  } catch {
    return emptySummary();
  }
}

/**
 * 读取自选股 / 基金 + 最新行情，供自选分析 Agent 使用。
 * 行情拉取失败时仍返回代码与名称，避免整个分析请求失败。
 */
export async function loadWatchlistContext() {
  if (cache.value && Date.now() - cache.at < CACHE_TTL) {
    return cache.value;
  }

  try {
    const api = watchApi();
    const lists = await Promise.all(
      WATCH_TYPES.map((type) => api.listWatchStocks(type).catch(() => []))
    );
    const fundList = uniqueFundRows(api.getLocalFocusFunds());
    const fundCodes = [
      ...new Set(
        fundList.map((fund) => normalizeFundCode(fund.code)).filter(Boolean)
      )
    ];

    const byType = {};
    lists.forEach((rows, index) => {
      if (!rows.length) return;
      const label = watchMetaOfType(WATCH_TYPES[index]).label;
      byType[label] = (byType[label] || 0) + rows.length;
    });

    const fundQuotePromise = fundCodes.length
      ? withTimeout(
          marketApi().loadFundQuotes(fundCodes),
          QUOTE_TIMEOUT
        ).catch(() => null)
      : Promise.resolve({});
    const quoteResults = await Promise.allSettled(
      WATCH_TYPES.map((type, index) =>
        lists[index].length
          ? withTimeout(api.loadWatchQuotes(lists[index], type), QUOTE_TIMEOUT)
          : Promise.resolve([])
      )
    );
    const fundQuotes = await fundQuotePromise;

    const stocks = [];
    WATCH_TYPES.forEach((type, index) => {
      const rows = lists[index];
      if (!rows.length) return;
      const marketLabel = watchMetaOfType(type).label;
      const quotes =
        quoteResults[index]?.status === "fulfilled"
          ? quoteResults[index].value
          : [];
      const quoteByCode = new Map();
      (quotes || []).forEach((quote) => {
        const key = String(quote?.code || "").toUpperCase();
        if (key) quoteByCode.set(key, quote);
      });

      rows.forEach((row) => {
        const quote =
          quoteByCode.get(String(row.code || "").toUpperCase()) || {};
        stocks.push({
          code: row.code,
          name: quote.name || row.name || row.code,
          market: marketLabel,
          price: asNumber(quote.price),
          changePercent: asNumber(quote.change),
          tag: row.tag || "",
          watchedAt: row.createdAt || row.created_at || ""
        });
      });
    });

    let funds = fundList
      .map((fund) => {
        const code = normalizeFundCode(fund.code);
        if (!code) return null;
        const quote = fundQuotes?.[code] || {};
        return {
          code,
          name: quote.name || code,
          nav: asNumber(quote.nav),
          dayChangePercent: asNumber(quote.dayChange),
          date: quote.date || "",
          watchedAt: fund.created_at || fund.createdAt || ""
        };
      })
      .filter(Boolean);

    const value = {
      updatedAt: new Date().toISOString(),
      counts: {
        stocks: stocks.length,
        funds: funds.length,
        byType
      },
      stocks: stocks.slice(0, MAX_ITEMS),
      funds: funds.slice(0, MAX_ITEMS),
      truncated: stocks.length > MAX_ITEMS || funds.length > MAX_ITEMS
    };
    cache = { at: Date.now(), value };
    return value;
  } catch {
    return {
      updatedAt: new Date().toISOString(),
      counts: { stocks: 0, funds: 0, byType: {} },
      stocks: [],
      funds: [],
      truncated: false
    };
  }
}