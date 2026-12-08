/**
 * 股票行情快照 · 供 AI 助手在服务端拉取「最近 N 个交易日」的日 K 数据
 *
 * 为什么放在服务端：
 *   浏览器直连东方财富 / 腾讯会被 CORS、Referer 和系统代理拦住；
 *   这里由 Node 代取，再把压缩后的走势摘要交给大模型分析。
 *
 * 数据源：
 *   1. 东方财富 push2his 日 K（前复权）—— A股 / 港股 / 美股 / 日股 / 韩股
 *   2. 腾讯 ifzq.gtimg.cn 日 K（前复权）—— A股 / 港股兜底
 *   3. 东方财富 codetable 搜索 —— 中英文名称 → 代码
 */

const REQUEST_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const KLINE_HOSTS = [
  "https://push2his.eastmoney.com",
  "https://push2delay.eastmoney.com"
];

const SEARCH_URL = "https://search-codetable.eastmoney.com/codetable/search/web";

const REQUEST_TIMEOUT_MS = 9000;
const EAST_TIMEOUT_MS = 4500;
const EAST_COOLDOWN_MS = 3 * 60 * 1000;
const DEFAULT_TRADING_DAYS = 22;
const MAX_TRADING_DAYS = 120;
const CACHE_TTL_MS = 60 * 1000;
const CACHE_MAX = 120;

/** 用户问「最近一段时间」时，用关键词决定拉多少根日 K */
const WINDOW_RULES = [
  { pattern: /今天|今日|当天|盘中/, days: 5 },
  { pattern: /本周|这周|一周|7 ?天|5 ?天/, days: 10 },
  { pattern: /两周|半个月|2 ?周/, days: 15 },
  { pattern: /三个月|3 ?个月|一季|季度/, days: 66 },
  { pattern: /半年|6 ?个月|六个月/, days: 120 },
  { pattern: /一个月|1 ?个月|近月|这月|上个?月|近期|最近/, days: 22 }
];

/** 只有这类问题才值得为它多拉一次行情 */
const TREND_INTENT_RE =
  /走势|行情|表现|涨跌|涨幅|跌幅|技术面|趋势|均线|k线|K线|买点|卖点|回调|突破|放量|缩量|支撑|压力|波动|回撤|最近|近期|这周|本周|一个月|半个月|三个月|半年/;

/** 估值类问题同样需要价格序列做参照 */
const PRICE_INTENT_RE = /估值|贵不贵|值不值|合理价|目标价|低估|高估|便宜|贵吗/;

const cache = new Map();

function readCache(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit.value;
}

function writeCache(key, value) {
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
  cache.set(key, { at: Date.now(), value });
}

async function fetchJson(url, headers = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const response = await fetch(url, {
    headers: {
      "User-Agent": REQUEST_UA,
      Accept: "application/json, text/plain, */*",
      Referer: "https://quote.eastmoney.com/",
      ...headers
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`行情接口返回 ${response.status}`);
  const text = await response.text();
  return parseJsonLoose(text);
}

/** 东财部分接口会套一层 JSONP / 空回调，这里统一剥掉 */
function parseJsonLoose(text) {
  const raw = String(text || "").trim();
  if (!raw) throw new Error("行情接口返回为空");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("行情接口返回格式异常");
  return JSON.parse(raw.slice(start, end + 1));
}

/* ------------------------------------------------------------------ */
/* 代码 → 东方财富 secid                                               */
/* ------------------------------------------------------------------ */

function marketKindOf(market) {
  const m = Number(market);
  if (m === 105 || m === 106) return "US";
  if (m === 116) return "HK";
  if (m === 176) return "JP";
  if (m === 177) return "KR";
  return "CN";
}

/** 只有代码时，按代码形态推断东方财富市场号 */
function inferMarket(code) {
  const value = String(code || "").trim().toUpperCase();
  if (!value) return null;
  if (/^[A-Z][A-Z0-9.-]*$/.test(value)) return 105;
  if (/^\d{5}$/.test(value)) return 116;
  if (/^\d{6}$/.test(value)) {
    // 北交所：43/83/87/88/92 开头；其余沪市 6/9/5 开头，深市 0/1/2/3 开头
    if (/^(43|83|87|88|92)/.test(value)) return 0;
    if (/^(6|9|5)/.test(value)) return 1;
    return 0;
  }
  return null;
}

function toSecId(code, market) {
  const c = String(code || "").trim().toUpperCase();
  const m = market != null && Number.isFinite(Number(market)) ? Number(market) : inferMarket(c);
  if (m == null) return null;
  return `${m}.${c}`;
}

function toTencentSymbol(code, market) {
  const c = String(code || "").trim();
  const kind = marketKindOf(market);
  if (kind === "CN") {
    // 北交所 43/83/87/88/92 开头，沪市 6/9/5，深市其余
    if (/^(43|83|87|88|92)/.test(c)) return `bj${c}`;
    if (/^(6|9|5)/.test(c)) return `sh${c}`;
    return `sz${c}`;
  }
  if (kind === "HK") return `hk${c.replace(/\D/g, "").padStart(5, "0")}`;
  return null;
}

/* ------------------------------------------------------------------ */
/* 名称 / 代码搜索                                                     */
/* ------------------------------------------------------------------ */

const CODE_RE = /^(\d{5,6}|[A-Za-z][A-Za-z0-9.\-]{0,9})$/;

function cleanText(value, maxLength) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, maxLength);
}

/** 东方财富代码表搜索：中英文名称 / 代码 → 候选标的 */
export async function searchStocks(keyword, limit = 6) {
  const kw = cleanText(keyword, 30);
  if (!kw) return [];
  const url = `${SEARCH_URL}?client=web&keyword=${encodeURIComponent(
    kw
  )}&pageIndex=1&pageSize=${Math.min(Math.max(limit, 1), 20)}`;
  const data = await fetchJson(url);
  const rows = Array.isArray(data?.result) ? data.result : [];
  return rows
    .filter((row) => row?.code && row?.shortName)
    .map((row) => ({
      code: String(row.code).trim(),
      name: String(row.shortName).trim(),
      market: row.market != null ? Number(row.market) : null,
      typeName: cleanText(row.securityTypeName, 12)
    }));
}

/** 从一句话里挑出最可能的股票代码（6 位 / 5 位 / 大写字母代码） */
export function codeFromText(text) {
  const raw = String(text || "");
  const latin = raw.match(/\b[A-Z]{2,5}(?:\.[A-Z]{1,2})?\b/);
  if (latin && !/^(PE|PB|PS|ROE|ETF|LOF|IPO|GDP|CPI|AI|MACD|KDJ|RSI|DCF)$/.test(latin[0])) {
    return latin[0];
  }
  const six = raw.match(/(?<!\d)(\d{6})(?!\d)/);
  if (six) return six[1];
  const five = raw.match(/(?<!\d)(\d{5})(?!\d)/);
  return five ? five[1] : null;
}

/** 从一句话里挑出候选中文名称：先剔掉问句里的功能词，再取 2-6 字片段 */
function nameCandidates(text) {
  const raw = String(text || "");
  const noise =
    /帮我|帮忙|看看|看一下|分析|判断|怎么|怎么样|如何|哪些|什么|是不是|能不能|可不可以|可以|现在|今天|明天|最近|近期|这几天|这周|本周|这个月|一个月|半个月|三个月|半年|走势|行情|表现|涨跌|涨幅|跌幅|技术面|趋势|均线|股票|个股|这只|那只|这票|那票|值得|应该|要不要|请问|一下|贵不贵|值不值|贵吗|便宜吗|高估|低估|合理价|目标价|估值|吗|呢|吧|啊|的|了|和|与|或/g;
  const stripped = raw
    .replace(noise, " ")
    .replace(/[，。！？、,.!?;；:：""''（）()\[\]【】\s]+/g, " ");

  return [...new Set(stripped.match(/[\u4e00-\u9fa5]{2,6}/g) || [])].slice(0, 3);
}

const NON_STOCK_TYPE_RE = /基金|债|期货|期权|指数|概念|板块|行业|地域|ETF|LOF|可转|权证|外汇/;

function pickBestMatch(found, name) {
  const candidates = found.filter((item) => !/^BK/i.test(item.code || ""));
  const stocks = candidates.filter(
    (item) => !NON_STOCK_TYPE_RE.test(item.typeName || "")
  );
  const pool = stocks.length ? stocks : candidates;
  return (
    pool.find((item) => item.name === name) ||
    pool.find((item) => item.name.includes(name) || name.includes(item.name)) ||
    pool[0] ||
    null
  );
}

/** 名称 → 标的：先精确，再模糊；关键词太长时逐级截短重试 */
async function resolveByName(name) {
  const target = cleanText(name, 30);
  if (!target) return null;
  const keywords = [target, target.slice(0, 4), target.slice(0, 3)].filter(
    (value, index, list) => value.length >= 2 && list.indexOf(value) === index
  );

  for (const keyword of keywords) {
    const found = await searchStocks(keyword, 6).catch(() => []);
    if (!found.length) continue;
    const picked = pickBestMatch(found, target);
    if (!picked) continue;
    const secid = toSecId(picked.code, picked.market);
    if (!secid) continue;
    return {
      code: picked.code.toUpperCase(),
      name: picked.name,
      market: picked.market,
      secid,
      typeName: picked.typeName
    };
  }
  return null;
}

/**
 * 把调用方给的 holding 或用户问题解析成 { code, name, market, secid }
 * 解析不到返回 null（不抛错，避免拖垮整轮对话）
 */
export async function resolveStock(input = {}, text = "") {
  const code = cleanText(input.code, 12);
  const name = cleanText(input.name, 30);
  const market =
    input.market != null && Number.isFinite(Number(input.market))
      ? Number(input.market)
      : null;

  if (code && CODE_RE.test(code)) {
    const secid = toSecId(code, market);
    if (!secid) return null;
    if (/^BK/i.test(code)) return null;
    let resolvedName = name;
    if (!resolvedName) {
      const found = await searchStocks(code, 3).catch(() => []);
      const exact = found.find((item) => item.code === code) || found[0];
      if (exact) resolvedName = exact.name;
    }
    return {
      code: code.toUpperCase(),
      name: resolvedName || code.toUpperCase(),
      market: market ?? inferMarket(code),
      secid
    };
  }

  if (name) {
    return resolveByName(name);
  }

  // 最后才从自然语言里猜，避免把「白酒板块」当成股票
  const codeCandidate = codeFromText(text);
  if (codeCandidate) {
    return resolveStock({ code: codeCandidate }, "");
  }

  for (const candidate of nameCandidates(text)) {
    const found = await resolveByName(candidate);
    if (found) return found;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* 日 K 数据                                                           */
/* ------------------------------------------------------------------ */

function pickWindowDays(text) {
  const raw = String(text || "");
  for (const rule of WINDOW_RULES) {
    if (rule.pattern.test(raw)) return Math.min(rule.days, MAX_TRADING_DAYS);
  }
  return DEFAULT_TRADING_DAYS;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** 东方财富连续失败后短暂熔断，避免每条消息都卡在同一个死接口上 */
let eastDownUntil = 0;

async function fetchEastKlines(secid, limit) {
  if (Date.now() < eastDownUntil) throw new Error("东方财富行情暂时不可用");

  const query = [
    "fields1=f1,f2,f3,f4,f5,f6",
    "fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
    "klt=101",
    "fqt=1",
    "end=20500101",
    `lmt=${limit}`,
    `secid=${encodeURIComponent(secid)}`
  ].join("&");

  let lastError = null;
  for (const host of KLINE_HOSTS) {
    try {
      const data = await fetchJson(
        `${host}/api/qt/stock/kline/get?${query}`,
        {},
        EAST_TIMEOUT_MS
      );
      const block = data?.data;
      if (!block || !Array.isArray(block.klines) || !block.klines.length) {
        lastError = new Error("东方财富未返回 K 线");
        continue;
      }
      const rows = block.klines
        .map((line) => {
          const parts = String(line).split(",");
          const [date, open, close, high, low, volume, amount] = parts;
          const closeValue = num(close);
          if (!date || closeValue == null) return null;
          return {
            date,
            open: num(open),
            high: num(high),
            low: num(low),
            close: closeValue,
            volume: num(volume) ?? 0,
            amount: num(amount),
            changePct: num(parts[8])
          };
        })
        .filter(Boolean);
      if (!rows.length) {
        lastError = new Error("东方财富 K 线为空");
        continue;
      }
      return {
        name: cleanText(block.name, 30),
        code: cleanText(block.code, 12),
        rows,
        source: "东方财富"
      };
    } catch (error) {
      lastError = error;
    }
  }
  eastDownUntil = Date.now() + EAST_COOLDOWN_MS;
  throw lastError || new Error("东方财富 K 线获取失败");
}

async function fetchTencentKlines(code, market, limit) {
  const symbol = toTencentSymbol(code, market);
  if (!symbol) throw new Error("该市场不支持腾讯兜底");
  const url =
    "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=" +
    encodeURIComponent(symbol) +
    `,day,,,${limit},qfq`;
  const data = await fetchJson(url, { Referer: "https://gu.qq.com/" });
  const block = data?.data?.[symbol];
  const list = block?.qfqday || block?.day;
  if (!Array.isArray(list) || !list.length) throw new Error("腾讯未返回 K 线");
  const rows = list
    .map((row) => {
      const closeValue = num(row[2]);
      if (!row[0] || closeValue == null) return null;
      return {
        date: String(row[0]),
        open: num(row[1]),
        close: closeValue,
        high: num(row[3]),
        low: num(row[4]),
        volume: num(row[5]) ?? 0,
        amount: null,
        changePct: null
      };
    })
    .filter(Boolean);
  if (!rows.length) throw new Error("腾讯 K 线为空");
  return { name: "", code, rows, source: "腾讯" };
}

/** 补齐数据源没给的涨跌幅；最后一根若是当日盘中数据则标注 */
function decorateRows(rows) {
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i].changePct == null && i > 0) {
      const prev = rows[i - 1].close;
      if (prev > 0) {
        rows[i].changePct = ((rows[i].close - prev) / prev) * 100;
      }
    }
  }
  const today = new Date().toISOString().slice(0, 10);
  const last = rows[rows.length - 1];
  return {
    rows,
    partialLastBar: !!last && last.date >= today
  };
}

/** 美股日 K 新浪兜底（东财不可用时；新浪一次返回全量历史，这里只保留最近 N 根） */
async function fetchSinaUsKlines(code, limit) {
  const varName = `_ai_${Date.now()}`;
  const url =
    "https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var%20" +
    encodeURIComponent(varName) +
    "=/US_MinKService.getDailyK?symbol=" +
    encodeURIComponent(String(code).toUpperCase()) +
    "&___qn=3";
  const response = await fetch(url, {
    headers: {
      "User-Agent": REQUEST_UA,
      Referer: "https://finance.sina.com.cn/"
    },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  if (!response.ok) throw new Error(`新浪行情返回 ${response.status}`);
  const text = await response.text();
  const start = text.indexOf("[{");
  const end = text.lastIndexOf("]");
  if (start < 0 || end <= start) throw new Error("新浪未返回 K 线");
  const list = JSON.parse(text.slice(start, end + 1));
  if (!Array.isArray(list) || !list.length) throw new Error("新浪 K 线为空");
  const rows = list
    .map((row) => {
      const closeValue = num(row.c);
      if (!row.d || closeValue == null) return null;
      return {
        date: String(row.d),
        open: num(row.o),
        high: num(row.h),
        low: num(row.l),
        close: closeValue,
        volume: num(row.v) ?? 0,
        amount: num(row.a) || null,
        changePct: null
      };
    })
    .filter(Boolean);
  if (!rows.length) throw new Error("新浪 K 线为空");
  return { name: "", code: String(code).toUpperCase(), rows: rows.slice(-limit), source: "新浪" };
}

/** 拉取日 K：东财优先，A股/港股用腾讯兜底，美股用新浪兜底；结果缓存 60 秒 */
export async function fetchDailyKlines(stock, limit = DEFAULT_TRADING_DAYS) {
  const days = Math.min(Math.max(Number(limit) || DEFAULT_TRADING_DAYS, 5), MAX_TRADING_DAYS);
  const key = `${stock.secid}:${days}`;
  const cached = readCache(key);
  if (cached) return cached;

  let result;
  try {
    result = await fetchEastKlines(stock.secid, days);
  } catch (error) {
    const kind = marketKindOf(stock.market);
    if (kind === "CN" || kind === "HK") {
      result = await fetchTencentKlines(stock.code, stock.market, days);
    } else if (kind === "US") {
      result = await fetchSinaUsKlines(stock.code, days);
    } else {
      throw error;
    }
  }

  const { rows, partialLastBar } = decorateRows(result.rows.slice(-days));
  const value = { ...result, rows, partialLastBar };
  writeCache(key, value);
  return value;
}

/* ------------------------------------------------------------------ */
/* 摘要与提示词                                                        */
/* ------------------------------------------------------------------ */

function round2(value) {
  return value == null ? null : Math.round(value * 100) / 100;
}

function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, item) => sum + item, 0) / values.length;
}

function movingAverage(rows, period, offset = 0) {
  const end = rows.length - offset;
  const start = end - period;
  if (start < 0) return null;
  return mean(rows.slice(start, end).map((row) => row.close));
}

function formatWan(value, digits = 2) {
  if (value == null) return "暂缺";
  const abs = Math.abs(value);
  if (abs >= 1e8) return `${(value / 1e8).toFixed(digits)} 亿`;
  if (abs >= 1e4) return `${(value / 1e4).toFixed(digits)} 万`;
  return String(round2(value));
}

export function summarizeSeries(rows) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const first = rows[0];
  const last = rows[rows.length - 1];
  const closes = rows.map((row) => row.close);
  const highs = rows.map((row) => row.high ?? row.close);
  const lows = rows.map((row) => row.low ?? row.close);

  const changePct =
    rows.length > 1 && first.close > 0
      ? ((last.close - first.close) / first.close) * 100
      : null;
  const high = Math.max(...highs);
  const low = Math.min(...lows);
  const amplitude = low > 0 ? ((high - low) / low) * 100 : null;

  const returns = [];
  for (let i = 1; i < rows.length; i += 1) {
    const prev = rows[i - 1].close;
    if (prev > 0) returns.push((rows[i].close - prev) / prev);
  }
  const volatility = returns.length > 1 ? Math.sqrt(mean(returns.map((r) => r * r)) * 252) * 100 : null;

  let peak = rows[0].close;
  let maxDrawdown = 0;
  for (const row of rows) {
    if (row.close > peak) peak = row.close;
    if (peak > 0) {
      const drawdown = ((row.close - peak) / peak) * 100;
      if (drawdown < maxDrawdown) maxDrawdown = drawdown;
    }
  }

  const amounts = rows.map((row) => row.amount).filter((value) => value > 0);
  const ma5 = rows.length >= 5 ? movingAverage(rows, 5) : null;
  const ma10 = rows.length >= 10 ? movingAverage(rows, 10) : null;
  const ma20 = rows.length >= 20 ? movingAverage(rows, 20) : null;

  return {
    days: rows.length,
    from: first.date,
    to: last.date,
    firstClose: first.close,
    lastClose: last.close,
    changePct,
    high,
    low,
    amplitude,
    avgAmount: amounts.length ? mean(amounts) : null,
    upDays: rows.filter((row) => (row.changePct ?? 0) > 0).length,
    downDays: rows.filter((row) => (row.changePct ?? 0) < 0).length,
    volatility,
    maxDrawdown,
    ma5,
    ma10,
    ma20,
    vsMa20: ma20 ? ((last.close - ma20) / ma20) * 100 : null,
    avgVolume: mean(rows.map((row) => row.volume).filter((value) => value > 0))
  };
}

function formatSignedPct(value, digits = 2) {
  if (value == null) return "暂缺";
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

function formatUnsignedPct(value, digits = 2) {
  if (value == null) return "暂缺";
  return `${value.toFixed(digits)}%`;
}

function formatPrice(value) {
  if (value == null) return "暂缺";
  const abs = Math.abs(value);
  if (abs >= 1000) return value.toFixed(1);
  if (abs >= 10) return value.toFixed(2);
  return value.toFixed(3);
}

/**
 * 把走势数据压成一段可以直接塞进系统提示词的纯文本。
 * 单标的 22 个交易日约 1.4k 字符，控制在这里是为了不把上下文撑爆。
 */
export function buildTrendPromptBlock(stock, klines) {
  const allRows = klines?.rows || [];
  const summary = summarizeSeries(allRows);
  if (!summary) return "";

  // 技术面评分需要长窗口，但逐日明细只列最近 22 根，避免把提示词撑爆
  const maxRows = 22;
  const rows =
    allRows.length > maxRows ? allRows.slice(-maxRows) : allRows;

  const name = stock.name || klines.name || stock.code;
  const typeName = stock.typeName ? `，${stock.typeName}` : "";
  const amountText = summary.avgAmount
    ? `；日均成交额 ${formatWan(summary.avgAmount)}`
    : "；成交额：数据源未提供（用成交量判断量能即可）";

  const changeText =
    summary.changePct == null
      ? `涨跌幅 暂缺（仅 ${summary.days} 个交易日，收盘 ${formatPrice(summary.lastClose)}）`
      : `涨跌幅 ${formatSignedPct(summary.changePct)}（${formatPrice(summary.firstClose)} → ${formatPrice(summary.lastClose)}）`;

  const lines = [
    "【服务端已拉取的真实行情】以下数据由 Node 直接从行情接口获取，可以直接引用，不要再说“无法获取价格”；也不要改动这些数字。",
    `标的：${name}（${stock.code}${typeName}）｜数据源：${klines.source} 日 K 前复权｜区间：${summary.from} 至 ${summary.to}，共 ${summary.days} 个交易日`,
    `区间统计：${changeText}；最高 ${formatPrice(summary.high)} / 最低 ${formatPrice(summary.low)}（振幅 ${formatUnsignedPct(summary.amplitude)}）；上涨 ${summary.upDays} 天 / 下跌 ${summary.downDays} 天；年化波动率 ${summary.volatility == null ? "暂缺" : `${summary.volatility.toFixed(1)}%`}；最大回撤 ${formatSignedPct(summary.maxDrawdown)}${amountText}`,
    `均线：MA5 ${formatPrice(summary.ma5)} / MA10 ${formatPrice(summary.ma10)} / MA20 ${formatPrice(summary.ma20)}；最新收盘相对 MA20 ${formatSignedPct(summary.vsMa20)}`,
    rows.length < allRows.length
      ? `逐日数据（日期 开 高 低 收 涨跌幅 成交量）：以下只列最近 ${rows.length} 根，更早的 ${allRows.length - rows.length} 根已用于区间统计与技术指标计算`
      : "逐日数据（日期 开 高 低 收 涨跌幅 成交量）："
  ];

  for (const row of rows) {
    lines.push(
      `${row.date.slice(5)} ${formatPrice(row.open)} ${formatPrice(row.high)} ${formatPrice(
        row.low
      )} ${formatPrice(row.close)} ${formatSignedPct(row.changePct)} ${formatWan(
        row.volume
      )}手`
    );
  }

  if (klines.partialLastBar) {
    lines.push("注意：最后一根 K 线是当日盘中数据，成交量尚未走完，不要把它当作全天量能对比。");
  }
  if (summary.days < 5) {
    lines.push(
      `注意：该标的只有 ${summary.days} 个交易日数据（上市时间短），均线、波动率和区间涨跌幅大多无法计算，只能描述已有这几天的价格与换手情况，不要套用长期技术形态。`
    );
  }
  lines.push(
    "使用要求：先给走势结论（趋势方向、区间表现、量能变化），再列关键位置（近期高点 / 低点 / 均线）；需要估值或买点判断时再结合对应方法；数据缺失的字段明确写“暂缺”，不要用常识补齐。"
  );
  return lines.join("\n");
}

/** 用户这个问题是否需要实时行情数据 */
export function needsMarketData(text) {
  const question = String(text || "");
  return TREND_INTENT_RE.test(question) || PRICE_INTENT_RE.test(question);
}

/**
 * 统一入口：解析标的 → 拉 K 线 → 生成提示词块
 * @returns {Promise<null | { stock, block, summary, days, source }>}
 */
export async function getStockTrendContext({
  stock,
  text,
  force = false,
  minDays = 0
} = {}) {
  const question = String(text || "");
  const wantsTrend =
    force || TREND_INTENT_RE.test(question) || PRICE_INTENT_RE.test(question);
  const explicit = stock && (stock.code || stock.name);

  if (!wantsTrend && !explicit) return null;

  const resolved = await resolveStock(stock || {}, question);
  if (!resolved) return null;

  const days = Math.max(pickWindowDays(question), Number(minDays) || 0);
  const klines = await fetchDailyKlines(resolved, days);
  const summary = summarizeSeries(klines.rows);
  if (!summary) return null;

  const merged = { ...resolved, name: resolved.name || klines.name };
  return {
    stock: merged,
    block: buildTrendPromptBlock(merged, klines),
    summary,
    days: summary.days,
    source: klines.source,
    rows: klines.rows,
    lastBarDate: summary.to
  };
}