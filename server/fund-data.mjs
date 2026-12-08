/**
 * 基金净值快照 · 供 AI 助手在服务端拉取「最近 N 个交易日」的净值数据
 *
 * 数据源：
 *   1. 东财数据中心 RPT_FUND_RANK —— 基金名称 / 类型 / 最新净值 / 阶段涨幅 / 夏普排名
 *   2. 东财 f10 lsjz 接口 —— 历史单位净值与累计净值（每页 20 条，按需翻页）
 *   3. 东财 push2his —— 沪深300 作为权益类基金的同期基准
 *   4. 东财基金搜索 —— 中英文名称 → 6 位基金代码
 */

const REQUEST_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

const FUND_DC_HOSTS = [
  "https://datacenter.eastmoney.com/securities/api/data/v1/get",
  "https://datacenter-web.eastmoney.com/api/data/v1/get"
];
const FUND_SEARCH_URL =
  "https://fundsuggest.eastmoney.com/FundSearch/api/FundSearchAPI.ashx";
const FUND_NAV_URL = "https://api.fund.eastmoney.com/f10/lsjz";
const INDEX_KLINE_URL = "https://push2his.eastmoney.com/api/qt/stock/kline/get";

const REQUEST_TIMEOUT_MS = 9000;
const NAV_PAGE_SIZE = 20;
const MAX_NAV_PAGES = 5;
const DEFAULT_TRADING_DAYS = 22;
const MAX_TRADING_DAYS = 100;
const CACHE_TTL_MS = 5 * 60 * 1000;
const CACHE_MAX = 100;
const BENCHMARK_CODE = "000300";
const BENCHMARK_SECID = "1.000300";
const BENCHMARK_NAME = "沪深300";

/** 债基 / 货币基金跟沪深300 比没有意义 */
const RATE_LIKE_TYPE_RE = /债|货币|理财|同业存单|固收/;

const FUND_INTENT_RE =
  /基金|净值|定投|ETF|LOF|联接|仓位|回撤|波动|持有|买入|卖出|赎|申购/;

const TREND_WORD_RE =
  /走势|表现|涨跌|涨幅|跌幅|最近|近期|这周|本周|一个月|半个月|三个月|半年|收益|赚|亏|跌了|涨了|怎么样|能买|该不该|值不值|要不要/;

/** 画线用的噪声词：从问句里剥掉后再当基金名称去搜 */
const FUND_NOISE_RE =
  /帮我|帮忙|看看|看一下|分析|判断|怎么|怎么样|如何|哪些|什么|是不是|能不能|可不可以|可以|现在|今天|明天|最近|近期|这几天|这周|本周|这个月|一个月|半个月|三个月|半年|走势|行情|表现|涨跌|涨幅|跌幅|净值|基金|定投|技术面|趋势|均线|值得|应该|要不要|请问|一下|能买|该不该|值不值|持有|收益|赚|亏|吗|呢|吧|啊|的|了|和|与|或/g;

const FUND_SUFFIX_SCORE = [
  { pattern: /(\(LOF\))?A$/i, score: 4 },
  { pattern: /(\(LOF\))?C$/i, score: 1 },
  { pattern: /T$/i, score: -4 },
  { pattern: /^[^()]+$/, score: 1 }
];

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
      Referer: "https://fund.eastmoney.com/",
      ...headers
    },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!response.ok) throw new Error(`基金接口返回 ${response.status}`);
  return JSON.parse(await response.text());
}

function cleanText(value, maxLength) {
  return String(value ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function normalizeFundCode(code) {
  const raw = String(code || "").trim().replace(/\D/g, "");
  if (!raw) return "";
  return raw.padStart(6, "0").slice(-6);
}

/* ------------------------------------------------------------------ */
/* 搜索：名称 → 代码                                                   */
/* ------------------------------------------------------------------ */

export async function searchFunds(keyword, limit = 6) {
  const kw = cleanText(keyword, 30);
  if (!kw) return [];
  const url =
    `${FUND_SEARCH_URL}?m=1&key=${encodeURIComponent(kw)}&_=${Date.now()}`;
  const data = await fetchJson(url);
  const rows = Array.isArray(data?.Datas) ? data.Datas : [];
  return rows
    .filter(
      (row) =>
        row?.CODE &&
        row?.NAME &&
        // CATEGORYDESC：基金 / 指数 / 股票 等，只保留基金
        (row.CATEGORYDESC == null || row.CATEGORYDESC === "基金")
    )
    .map((row) => ({
      code: normalizeFundCode(row.CODE),
      name: cleanText(row.NAME, 40),
      type: cleanText(row.CATEGORYDESC, 12)
    }))
    .filter((row) => /^\d{6}$/.test(row.code))
    .slice(0, limit);
}

/** 名称候选：剥掉问句功能词后的 2-8 字片段 */
function fundNameCandidates(text) {
  const stripped = String(text || "")
    .replace(FUND_NOISE_RE, " ")
    .replace(/[，。！？、,.!?;；:：""''（）()\[\]【】\s]+/g, " ");
  return [...new Set(stripped.match(/[\u4e00-\u9fa5]{2,8}/g) || [])].slice(0, 3);
}

/** 在搜索结果里挑最像的那只：必须有名字重叠，其次看份额类型与名称长度 */
function pickFund(found, keyword) {
  const key = String(keyword || "").replace(/\s/g, "");
  const scored = found
    .map((item) => {
      const name = item.name.replace(/\s/g, "");
      const exact = name === key;
      // 完全沾不上边的结果直接丢弃，避免「我的自选股风险」匹配到「南方黄金股A」
      const contains = name.includes(key) || key.includes(name);
      if (!exact && !contains) return { item, score: -1 };

      let score = exact ? 100 : name.startsWith(key) ? 60 : 20;
      if (key.length <= 2) score -= 10;
      for (const rule of FUND_SUFFIX_SCORE) {
        if (rule.pattern.test(name)) {
          score += rule.score;
          break;
        }
      }
      score += Math.max(0, 10 - name.length / 4);
      return { item, score };
    })
    .filter((entry) => entry.score >= 10)
    .sort((a, b) => b.score - a.score);
  return scored.length ? scored[0].item : null;
}

/* ------------------------------------------------------------------ */
/* 概况：名称 / 类型 / 阶段涨幅                                         */
/* ------------------------------------------------------------------ */

export async function fetchFundProfile(code) {
  const fundCode = normalizeFundCode(code);
  if (!/^\d{6}$/.test(fundCode)) throw new Error("基金代码无效");

  const key = `profile:${fundCode}`;
  const cached = readCache(key);
  if (cached) return cached;

  const query = new URLSearchParams({
    reportName: "RPT_FUND_RANK",
    columns: "ALL",
    filter: `(SECURITY_CODE="${fundCode}")(FUND_TYPE<>"全部")`,
    pageNumber: "1",
    pageSize: "5",
    source: "WEB",
    client: "WEB",
    _: String(Date.now())
  });

  let lastError = null;
  for (const host of FUND_DC_HOSTS) {
    try {
      const data = await fetchJson(`${host}?${query.toString()}`);
      const rows = Array.isArray(data?.result?.data) ? data.result.data : [];
      const row = rows.find((item) => item?.SECURITY_CODE) || null;
      if (!row) {
        lastError = new Error("暂无该基金概况");
        continue;
      }
      const value = {
        code: normalizeFundCode(row.SECURITY_CODE || fundCode),
        name: cleanText(row.FUND_NAME, 40) || fundCode,
        type: cleanText(row.FUND_TYPE, 12),
        stockType: cleanText(row.STOCKTYPE, 12),
        investArea: cleanText(row.INVEST_AREA, 12),
        company: cleanText(row.ORG_NAME, 30),
        nav: num(row.PER_NAV),
        navDate: cleanText(row.NAV_DATE, 10).slice(0, 10),
        dayChange: num(row.CHANGE),
        scale: num(row.FUND_SCALE),
        riskLevel: cleanText(row.RISK_LEVE, 10),
        sharpeRank1y: cleanText(row.SIM_SHARPE_RANK1Y, 20),
        stages: {
          w1: num(row.CHANGE_7DAYS),
          m1: num(row.CHANGE_MONTH),
          m3: num(row.CHANGE_3MONTHS),
          m6: num(row.CHANGE_6MONTHS),
          y1: num(row.CHANGE_YEAR),
          ytd: num(row.CHANGE_YIELD),
          sinceInception: num(row.CHANGE_FOUNDLD)
        }
      };
      writeCache(key, value);
      return value;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("基金概况加载失败");
}

/* ------------------------------------------------------------------ */
/* 净值序列                                                            */
/* ------------------------------------------------------------------ */

async function fetchNavPage(fundCode, pageIndex) {
  const url =
    `${FUND_NAV_URL}?fundCode=${fundCode}&pageIndex=${pageIndex}` +
    `&pageSize=${NAV_PAGE_SIZE}&startDate=&endDate=&_=${Date.now()}`;
  const data = await fetchJson(url, {
    Referer: "https://fundf10.eastmoney.com/"
  });
  const rows = Array.isArray(data?.Data?.LSJZList) ? data.Data.LSJZList : [];
  return rows
    .map((row) => ({
      date: cleanText(row.FSRQ, 10),
      nav: num(row.DWJZ),
      accNav: num(row.LJJZ),
      changePct: num(row.JZZZL)
    }))
    .filter((row) => row.date && row.nav != null);
}

/**
 * 拉最近 N 个交易日的净值：接口每页 20 条，按需翻页。
 * 定开基金、部分 QDII 是周更净值，这里按「日历天数」截取，避免把 22 个净值点当成 1 个月。
 * @returns {Promise<{ rows: Array, sparse: boolean, gapDays: number }>}
 */
export async function fetchFundNavHistory(code, days = DEFAULT_TRADING_DAYS) {
  const fundCode = normalizeFundCode(code);
  if (!/^\d{6}$/.test(fundCode)) throw new Error("基金代码无效");

  const target = Math.min(Math.max(Number(days) || DEFAULT_TRADING_DAYS, 5), MAX_TRADING_DAYS);
  const calendarDays = Math.round(target * 1.45) + 7;
  const cutoff = new Date(Date.now() - calendarDays * 86400000)
    .toISOString()
    .slice(0, 10);
  const key = `nav:${fundCode}:${target}`;
  const cached = readCache(key);
  if (cached) return cached;

  const collected = [];
  let lastError = null;
  for (let page = 1; page <= MAX_NAV_PAGES; page += 1) {
    try {
      const rows = await fetchNavPage(fundCode, page);
      if (!rows.length) break;
      collected.push(...rows);
      const earliest = rows[rows.length - 1].date;
      if (rows.length < NAV_PAGE_SIZE) break;
      // 日更基金凑够目标根数即可；周更基金要一直翻到时间窗口之外
      const spanDays =
        (Date.parse(rows[0].date) - Date.parse(earliest)) / 86400000;
      const looksSparse = rows.length >= 3 && spanDays / (rows.length - 1) > 3;
      if (!looksSparse && collected.length >= target + NAV_PAGE_SIZE) break;
      if (earliest <= cutoff) break;
    } catch (error) {
      lastError = error;
      break;
    }
  }

  if (!collected.length) {
    throw lastError || new Error("未获取到基金净值");
  }

  const seen = new Set();
  const allRows = collected
    .filter((row) => {
      if (seen.has(row.date)) return false;
      seen.add(row.date);
      return true;
    })
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const gaps = [];
  for (let i = 1; i < allRows.length; i += 1) {
    const prev = Date.parse(allRows[i - 1].date);
    const curr = Date.parse(allRows[i].date);
    if (Number.isFinite(prev) && Number.isFinite(curr)) {
      gaps.push(Math.round((curr - prev) / 86400000));
    }
  }
  gaps.sort((a, b) => a - b);
  const gapDays = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 1;
  const sparse = gapDays > 3;

  // 日更按根数截取，周更按日历天数截取（避免 22 个点被当成一个月）
  let rows = sparse
    ? allRows.filter((row) => row.date >= cutoff)
    : allRows.slice(-target);
  if (rows.length < 2) rows = allRows.slice(-Math.min(allRows.length, sparse ? 3 : target));

  // 周更基金的 JZZZL 往往是 0，这里按相邻区间重算，并把口径标成「较上期」
  if (sparse) {
    rows = rows.map((row, index) => {
      if (index === 0) return { ...row, changePct: null };
      const prev = rows[index - 1].nav;
      return {
        ...row,
        changePct: prev > 0 ? ((row.nav - prev) / prev) * 100 : null
      };
    });
  }

  const value = { rows, sparse, gapDays };
  writeCache(key, value);
  return value;
}

/* ------------------------------------------------------------------ */
/* 基准：沪深300                                                       */
/* ------------------------------------------------------------------ */

async function fetchBenchmarkKlines(days) {
  const key = `benchmark:${days}`;
  const cached = readCache(key);
  if (cached !== null) return cached;

  const commit = (value) => {
    writeCache(key, value);
    return value;
  };

  const eastUrl =
    `${INDEX_KLINE_URL}?secid=${BENCHMARK_SECID}&klt=101&fqt=1&lmt=${days}` +
    `&end=20500101&fields1=f1,f2,f3&fields2=f51,f53`;
  try {
    const data = await fetchJson(eastUrl, { Referer: "https://quote.eastmoney.com/" }, 4500);
    const lines = Array.isArray(data?.data?.klines) ? data.data.klines : [];
    const rows = lines
      .map((line) => {
        const [date, close] = String(line).split(",");
        return date && num(close) != null ? { date, close: num(close) } : null;
      })
      .filter(Boolean);
    if (rows.length >= 2) return commit(rows);
  } catch {
    /* 继续用腾讯兜底 */
  }

  try {
    const url =
      "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=" +
      encodeURIComponent("sh000300") +
      `,day,,,${Math.min(days, 250)},qfq`;
    const data = await fetchJson(url, { Referer: "https://gu.qq.com/" }, 5000);
    const block = data?.data?.sh000300;
    const list = block?.qfqday || block?.day || [];
    const rows = list
      .map((row) => {
        const close = num(row[2]);
        return row[0] && close != null ? { date: String(row[0]), close } : null;
      })
      .filter(Boolean);
    if (rows.length >= 2) return commit(rows);
  } catch {
    /* 基准拿不到不影响主流程 */
  }

  return commit(null);
}

function benchmarkReturn(benchmark, from, to) {
  if (!benchmark?.length) return null;
  const start = benchmark.find((row) => row.date >= from) || benchmark[0];
  const end = [...benchmark].reverse().find((row) => row.date <= to) || benchmark[benchmark.length - 1];
  if (!start || !end || start.close <= 0) return null;
  return {
    name: BENCHMARK_NAME,
    from: start.date,
    to: end.date,
    changePct: ((end.close - start.close) / start.close) * 100
  };
}

/* ------------------------------------------------------------------ */
/* 统计与提示词                                                        */
/* ------------------------------------------------------------------ */

function mean(values) {
  if (!values.length) return null;
  return values.reduce((sum, item) => sum + item, 0) / values.length;
}

function movingAverage(rows, period) {
  if (rows.length < period) return null;
  return mean(rows.slice(-period).map((row) => row.nav));
}

export function summarizeFund(rows, meta = {}) {
  if (!Array.isArray(rows) || !rows.length) return null;
  const first = rows[0];
  const last = rows[rows.length - 1];
  const navs = rows.map((row) => row.nav);
  const periodsPerYear = meta.sparse ? 52 : 252;

  const changePct =
    rows.length > 1 && first.nav > 0
      ? ((last.nav - first.nav) / first.nav) * 100
      : null;

  const returns = [];
  for (let i = 1; i < rows.length; i += 1) {
    const prev = rows[i - 1].nav;
    if (prev > 0) returns.push((rows[i].nav - prev) / prev);
  }
  const volatility =
    returns.length > 1
      ? Math.sqrt(mean(returns.map((value) => value * value)) * periodsPerYear) * 100
      : null;

  let peak = rows[0].nav;
  let maxDrawdown = 0;
  for (const row of rows) {
    if (row.nav > peak) peak = row.nav;
    if (peak > 0) {
      const drawdown = ((row.nav - peak) / peak) * 100;
      if (drawdown < maxDrawdown) maxDrawdown = drawdown;
    }
  }

  const maxNav = Math.max(...navs);
  const minNav = Math.min(...navs);

  return {
    days: rows.length,
    sparse: meta.sparse === true,
    gapDays: meta.gapDays || 1,
    from: first.date,
    to: last.date,
    firstNav: first.nav,
    lastNav: last.nav,
    lastAccNav: last.accNav,
    changePct,
    maxNav,
    minNav,
    amplitude: minNav > 0 ? ((maxNav - minNav) / minNav) * 100 : null,
    upDays: rows.filter((row) => (row.changePct ?? 0) > 0).length,
    downDays: rows.filter((row) => (row.changePct ?? 0) < 0).length,
    volatility,
    maxDrawdown,
    ma5: movingAverage(rows, 5),
    ma10: movingAverage(rows, 10),
    ma20: movingAverage(rows, 20),
    vsMa20:
      movingAverage(rows, 20) != null
        ? ((last.nav - movingAverage(rows, 20)) / movingAverage(rows, 20)) * 100
        : null
  };
}

function formatPrice(value, digits = 4) {
  if (value == null) return "暂缺";
  return Number(value).toFixed(digits);
}

function formatPct(value, digits = 2) {
  if (value == null) return "暂缺";
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

function formatUnsignedPct(value, digits = 2) {
  if (value == null) return "暂缺";
  return `${value.toFixed(digits)}%`;
}

function formatScale(value) {
  if (value == null) return "暂缺";
  if (value >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`;
  if (value >= 1e4) return `${(value / 1e4).toFixed(2)} 万`;
  return String(Math.round(value));
}

export function buildFundPromptBlock(fund, rows, benchmark, meta = {}) {
  const summary = summarizeFund(rows, meta);
  if (!summary) return "";

  const typeText = [fund.type, fund.stockType].filter(Boolean).join(" / ");
  const stage = fund.stages || {};
  const stageText = [
    ["近1周", stage.w1],
    ["近1月", stage.m1],
    ["近3月", stage.m3],
    ["近6月", stage.m6],
    ["近1年", stage.y1],
    ["今年来", stage.ytd]
  ]
    .filter(([, value]) => value != null)
    .map(([label, value]) => `${label} ${formatPct(value)}`)
    .join(" / ");

  const sparse = summary.sparse === true;
  const unit = sparse ? "期" : "天";
  const cadence = sparse
    ? `该基金每 ${summary.gapDays} 天左右披露一次净值，以下 ${summary.days} 个净值点约覆盖这段时间，不要按「每日净值」解读`
    : "净值每日公布一次";
  const latestChange =
    fund.dayChange == null || (sparse && fund.dayChange === 0)
      ? ""
      : `，当期 ${formatPct(fund.dayChange)}`;

  const lines = [
    "【服务端已拉取的基金净值数据】以下数据由 Node 直接从基金接口获取，可以直接引用；不要改动这些数字，也不要套用股票的盘中分时或成交量逻辑。",
    `基金：${fund.name}（${fund.code}${typeText ? `，${typeText}` : ""}${fund.company ? `，${fund.company}` : ""}）｜规模 ${formatScale(fund.scale)}｜最新净值 ${formatPrice(fund.nav)}（${fund.navDate || "日期暂缺"}）${latestChange}`,
    `区间：${summary.from} 至 ${summary.to}，共 ${summary.days} 个净值点（${cadence}）`,
    `区间统计：净值涨跌 ${formatPct(summary.changePct)}（${formatPrice(summary.firstNav)} → ${formatPrice(summary.lastNav)}）；区间最高 ${formatPrice(summary.maxNav)} / 最低 ${formatPrice(summary.minNav)}；最大回撤 ${formatPct(summary.maxDrawdown)}；年化波动率 ${summary.volatility == null ? "暂缺" : `${summary.volatility.toFixed(1)}%`}；上涨 ${summary.upDays} ${unit} / 下跌 ${summary.downDays} ${unit}`,
    `净值均线${sparse ? "（按披露频率计算，MA5 约等于近 5 期）" : ""}：MA5 ${formatPrice(summary.ma5)} / MA10 ${formatPrice(summary.ma10)} / MA20 ${formatPrice(summary.ma20)}；最新净值相对 MA20 ${formatPct(summary.vsMa20)}`,
    stageText ? `阶段涨幅（东财口径，截至 ${fund.navDate || "最新"}）：${stageText}` : "",
    fund.sharpeRank1y ? `同类参考：近 1 年夏普 ${fund.sharpeRank1y}` : "",
    benchmark
      ? `同期基准：${benchmark.name} ${benchmark.from} 至 ${benchmark.to} 涨跌 ${formatPct(benchmark.changePct)}；本基金同期 ${formatPct(summary.changePct)}，超额 ${
          summary.changePct != null && benchmark.changePct != null
            ? `${(summary.changePct - benchmark.changePct).toFixed(2)} 个百分点`
            : "暂缺"
        }`
      : "",
    sparse
      ? "逐期净值（日期 单位净值 较上期 累计净值）："
      : "逐日净值（日期 单位净值 日涨跌 累计净值）："
  ].filter(Boolean);

  for (const row of rows) {
    lines.push(
      `${row.date.slice(5)} ${formatPrice(row.nav)} ${formatPct(row.changePct)} ${formatPrice(
        row.accNav
      )}`
    );
  }

  lines.push(
    sparse
      ? "使用要求：先给净值走势结论（区间表现、回撤、波动），注意这是低频披露的定开/周更产品，涨跌幅是「较上期」而不是单日；不要用单日涨跌的口径描述；不预测净值点位，不给申购/赎回指令，数据缺失写“暂缺”。"
      : "使用要求：先给净值走势结论（区间表现、回撤、波动），再说清是普涨还是结构性行情（有基准对比就引用超额）；基金净值每天只更新一次，通常是 T+1 晚间，缺少今日净值时不要当成已更新；不预测净值点位，不给申购/赎回指令，数据缺失写“暂缺”。"
  );
  return lines.join("\n");
}

/** 用户这个问题是否在问基金净值 / 基金走势 */
export function needsFundData(text) {
  return FUND_INTENT_RE.test(String(text || ""));
}

/**
 * 6 位代码是否更像基金：
 * 15x / 16x / 18x 是深市场内基金，50x / 51x / 52x / 56x / 58x 是沪市场内基金，519 是沪市老基金。
 * 000xxx 这类和深市股票重叠，不做推断。
 */
export function looksLikeFundCode(text) {
  const match = String(text || "").match(/(?<!\d)(\d{6})(?!\d)/);
  if (!match) return false;
  return /^(15|16|18|50|51|52|56|58|519)/.test(match[1]);
}

/**
 * 统一入口：解析基金 → 拉净值 → 生成提示词块
 * @returns {Promise<null | { fund, block, summary, days }>}
 */
export async function getFundTrendContext({ fund, text, force = false } = {}) {
  const question = String(text || "");
  const hasExplicit = !!(fund && (fund.code || fund.name));
  const mentionsFund = FUND_INTENT_RE.test(question);
  const codeInText = (question.match(/(?<!\d)(\d{6})(?!\d)/) || [])[1] || "";
  const candidates = fundNameCandidates(question);
  const wantsTrend = force || TREND_WORD_RE.test(question);

  // 没有基金关键词、没有代码、也提不出基金名，就别去打扰基金接口
  if (!hasExplicit && !mentionsFund && !codeInText && !candidates.length) return null;
  if (!wantsTrend) return null;

  // 同一个基金可能有 A/C/T 多个份额，优先 A，但某个份额没有净值时依次回退
  const targets = [];
  const pushTarget = (code, name) => {
    const normalized = normalizeFundCode(code);
    if (!/^\d{6}$/.test(normalized)) return;
    if (targets.some((item) => item.code === normalized)) return;
    targets.push({ code: normalized, name: cleanText(name, 40) });
  };

  if (fund?.code && /^\d{6}$/.test(normalizeFundCode(fund.code))) {
    pushTarget(fund.code, fund.name);
  } else if (fund?.name) {
    const found = await searchFunds(fund.name, 5).catch(() => []);
    const picked = pickFund(found, fund.name);
    if (picked) pushTarget(picked.code, picked.name);
  }

  if (!targets.length && codeInText) pushTarget(codeInText, "");

  if (!targets.length) {
    for (const candidate of candidates) {
      const found = await searchFunds(candidate, 6).catch(() => []);
      const picked = pickFund(found, candidate);
      if (!picked) continue;
      pushTarget(picked.code, picked.name);
      // 同一次搜索里的其它份额留着当备选
      for (const item of found) {
        if (targets.length >= 3) break;
        if (item.name.includes(picked.name.slice(0, 4))) {
          pushTarget(item.code, item.name);
        }
      }
      if (targets.length >= 3) break;
    }
  }

  if (!targets.length) return null;

  const days = pickWindowDays(question);
  for (const target of targets.slice(0, 3)) {
    let profile;
    try {
      profile = await fetchFundProfile(target.code);
    } catch {
      profile = {
        code: target.code,
        name: target.name || target.code,
        type: "",
        stockType: "",
        investArea: "",
        company: "",
        nav: null,
        navDate: "",
        dayChange: null,
        scale: null,
        sharpeRank1y: "",
        stages: {}
      };
    }
    if (!profile.name) profile.name = target.name || target.code;

    let history;
    try {
      history = await fetchFundNavHistory(profile.code, days);
    } catch {
      continue;
    }
    const rows = history?.rows || [];
    const summary = summarizeFund(rows, history);
    if (!summary) continue;

    const isRateLike = RATE_LIKE_TYPE_RE.test(
      `${profile.type}${profile.stockType}`
    );
    const overseas = /海外|QDII|美国|全球|香港|日本|欧洲|印度|越南|德国|法国/i.test(
      `${profile.investArea || ""}${profile.type || ""}`
    );
    const benchmark =
      isRateLike || overseas
        ? null
        : benchmarkReturn(
            await fetchBenchmarkKlines(days + 5),
            summary.from,
            summary.to
          );

    return {
      fund: profile,
      block: buildFundPromptBlock(profile, rows, benchmark, history),
      summary,
      days: summary.days,
      sparse: summary.sparse,
      benchmark
    };
  }
  return null;
}

/** 问题里提到的时间窗口 → 交易日数量 */
function pickWindowDays(text) {
  const raw = String(text || "");
  if (/三个月|3 ?个月|一季|季度/.test(raw)) return 66;
  if (/半年|6 ?个月|六个月/.test(raw)) return 100;
  if (/一个月|1 ?个月|近月|这月|上个?月|近期|最近/.test(raw)) return 22;
  if (/两周|半个月|2 ?周/.test(raw)) return 15;
  if (/本周|这周|一周|7 ?天|5 ?天/.test(raw)) return 10;
  if (/今天|今日|当前|现在/.test(raw)) return 5;
  return DEFAULT_TRADING_DAYS;
}