/**
 * 扩展数据代理：宏观、新闻公告、财报/IPO/分红日历、资金流、涨跌分布。
 * 仅访问公开页面接口，不保存用户数据。
 */

const EAST_DC = "https://datacenter-web.eastmoney.com/api/data/v1/get";
const EAST_PUSH = [
  "https://push2.eastmoney.com",
  "https://push2delay.eastmoney.com"
];
const EAST_POOL = "https://push2ex.eastmoney.com";
const POOL_UT = "7eea3edcaed734bea9cbfc24409ed989";

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  Referer: "https://data.eastmoney.com/",
  Accept: "application/json,text/plain,*/*"
};

function sendJson(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*"
  });
  res.end(JSON.stringify(body));
}

async function fetchText(url, timeoutMs = 9000) {
  let lastError = null;
  for (const host of url.startsWith("http") ? [""] : EAST_PUSH) {
    try {
      const response = await fetch(host + url, {
        headers: HEADERS,
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.text();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("数据请求失败");
}

async function fetchJson(url, timeoutMs = 9000) {
  const text = await fetchText(url, timeoutMs);
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("数据源返回格式异常");
  }
}

function eastDcUrl(reportName, extra = {}) {
  const params = new URLSearchParams({
    reportName,
    columns: "ALL",
    pageNumber: "1",
    pageSize: "100",
    source: "WEB",
    client: "WEB",
    ...extra
  });
  return `${EAST_DC}?${params.toString()}`;
}

async function eastDc(reportName, extra = {}) {
  const json = await fetchJson(eastDcUrl(reportName, extra));
  if (json?.success === false || !json?.result) return [];
  return Array.isArray(json.result.data) ? json.result.data : [];
}

function ymd(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const get = (type) => parts.find((part) => part.type === type)?.value || "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

function ymdCompact() {
  return ymd().replace(/-/g, "");
}

function shortDate(value) {
  const raw = String(value || "");
  const match = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}-${match[3]}` : raw;
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function stripHtml(value) {
  return String(value || "")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\s+/g, " ")
    .trim();
}

function seriesOf(rows, id, field = "VALUE", { skipZero = true } = {}) {
  return (rows || [])
    .filter((row) => String(row.INDICATOR_ID || "") === id)
    .map((row) => ({
      date: shortDate(row.REPORT_DATE),
      value: num(row[field])
    }))
    .filter((row) => row.date && row.value != null && (!skipZero || row.value !== 0))
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-36);
}

function indicator(rows, id, label, unit = "", options = {}) {
  const series = seriesOf(rows, id, "VALUE", options);
  const last = series[series.length - 1] || null;
  const prev = series[series.length - 2] || null;
  return {
    label,
    value: last?.value ?? null,
    previous: prev?.value ?? null,
    date: last?.date || "",
    unit,
    series
  };
}

async function fetchQuote(secid, fallbackName) {
  try {
    const text = await fetchText(
      `https://push2.eastmoney.com/api/qt/stock/get?secid=${encodeURIComponent(secid)}&fields=f43,f57,f58,f169,f170`
    );
    const data = JSON.parse(text)?.data;
    if (!data) return null;
    return {
      code: String(data.f57 || secid),
      name: String(data.f58 || fallbackName),
      price: num(data.f43) == null ? null : num(data.f43) / 100,
      change: num(data.f169) == null ? null : num(data.f169) / 100,
      changePct: num(data.f170) == null ? null : num(data.f170) / 100
    };
  } catch {
    return null;
  }
}

async function macroData() {
  const [usRows, cnCpiRows, cnPmiRows, dxy, vixy] = await Promise.all([
    eastDc("RPT_ECONOMICVALUE_USA", {
      pageSize: "400",
      sortColumns: "REPORT_DATE",
      sortTypes: "-1"
    }).catch(() => []),
    eastDc("RPT_ECONOMY_CPI", {
      pageSize: "36",
      sortColumns: "REPORT_DATE",
      sortTypes: "-1"
    }).catch(() => []),
    eastDc("RPT_ECONOMY_PMI", {
      pageSize: "36",
      sortColumns: "REPORT_DATE",
      sortTypes: "-1"
    }).catch(() => []),
    fetchQuote("100.UDI", "美元指数"),
    fetchQuote("107.VIXY", "VIX 短期期货 ETF")
  ]);

  const cnCpiSeries = cnCpiRows
    .map((row) => ({
      date: shortDate(row.REPORT_DATE),
      value: num(row.NATIONAL_SAME)
    }))
    .filter((row) => row.date && row.value != null && row.value !== 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-36);
  const cnPmiSeries = cnPmiRows
    .map((row) => ({
      date: shortDate(row.REPORT_DATE),
      value: num(row.MAKE_INDEX)
    }))
    .filter((row) => row.date && row.value != null && row.value !== 0)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-36);

  const cnIndicator = (label, series, unit) => ({
    label,
    value: series[series.length - 1]?.value ?? null,
    previous: series[series.length - 2]?.value ?? null,
    date: series[series.length - 1]?.date || "",
    unit,
    series
  });

  return {
    updatedAt: new Date().toISOString(),
    us: {
      cpi: indicator(usRows, "EMG00000733", "美国 CPI 同比", "%"),
      coreCpi: indicator(usRows, "EMG00000746", "美国核心 CPI 同比", "%"),
      pmi: indicator(usRows, "EMG00002790", "美国 ISM 制造业 PMI", ""),
      nfp: indicator(usRows, "EMG00152118", "美国新增非农就业", "千人", { skipZero: false }),
      unemployment: indicator(usRows, "EMG00001039", "美国失业率", "%")
    },
    cn: {
      cpi: cnIndicator("中国 CPI 同比", cnCpiSeries, "%"),
      pmi: cnIndicator("中国制造业 PMI", cnPmiSeries, "")
    },
    market: { dxy, vixy }
  };
}

async function newsData(url) {
  const code = String(url.searchParams.get("code") || "").replace(/\D/g, "").slice(-6);
  const keyword = String(url.searchParams.get("keyword") || code || "A股").trim().slice(0, 40);
  const limit = Math.max(1, Math.min(30, Number(url.searchParams.get("limit")) || 20));

  const annUrl =
    "https://np-anotice-stock.eastmoney.com/api/security/ann?" +
    new URLSearchParams({
      sr: "-1",
      page_size: String(limit),
      page_index: "1",
      ann_type: "A",
      client_source: "web",
      ...(code ? { stock_list: code } : {})
    }).toString();

  const searchParam = {
    uid: "",
    keyword,
    type: ["cmsArticleWebOld"],
    client: "web",
    clientType: "web",
    clientVersion: "curr",
    param: {
      cmsArticleWebOld: {
        searchScope: "default",
        sort: "time",
        pageIndex: 1,
        pageSize: limit,
        preTag: "<em>",
        postTag: "</em>"
      }
    }
  };
  const newsUrl =
    "https://search-api-web.eastmoney.com/search/jsonp?cb=cb&param=" +
    encodeURIComponent(JSON.stringify(searchParam));

  const newsFeedUrl =
    "https://np-listapi.eastmoney.com/comm/web/getNewsByColumns?" +
    new URLSearchParams({
      client: "web",
      biz: "web_news_col",
      column: "344",
      order: "1",
      needInteractData: "0",
      page_index: "1",
      page_size: String(Math.min(60, Math.max(limit * 2, 30))),
      req_trace: String(Date.now())
    }).toString();

  const [annText, newsText, feedText] = await Promise.all([
    fetchText(annUrl).catch(() => ""),
    fetchText(newsUrl).catch(() => ""),
    fetchText(newsFeedUrl).catch(() => "")
  ]);

  let announcements = [];
  try {
    const json = JSON.parse(annText);
    announcements = (json?.data?.list || []).map((row) => {
      const item = row.codes?.[0] || {};
      const stockCode = String(item.stock_code || code || "");
      return {
        id: row.art_code || `${stockCode}-${row.notice_date}`,
        title: stripHtml(row.title),
        date: shortDate(row.notice_date || row.display_time),
        stockCode,
        stockName: item.short_name || "",
        type: (row.columns || []).map((col) => col.column_name).filter(Boolean).join(" / "),
        url: stockCode
          ? `https://data.eastmoney.com/notices/detail/${stockCode}/${row.art_code}.html`
          : ""
      };
    });
  } catch {
    announcements = [];
  }

  let marketNews = [];
  try {
    const json = JSON.parse(feedText);
    marketNews = (json?.data?.list || []).map((row) => ({
      id: row.code || `${row.showTime}-${row.title}`,
      title: stripHtml(row.title),
      summary: stripHtml(row.summary).slice(0, 180),
      date: shortDate(row.showTime),
      media: row.mediaName || "东方财富",
      url: row.uniqueUrl || row.url || ""
    }));
  } catch {
    marketNews = [];
  }

  let news = [];
  try {
    const start = newsText.indexOf("(");
    const end = newsText.lastIndexOf(")");
    const payload = start >= 0 && end > start ? newsText.slice(start + 1, end) : newsText;
    const json = JSON.parse(payload);
    news = (json?.result?.cmsArticleWebOld || []).map((row) => ({
      id: row.code || `${row.date}-${row.title}`,
      title: stripHtml(row.title),
      summary: stripHtml(row.content).slice(0, 180),
      date: shortDate(row.date),
      media: row.mediaName || "东方财富",
      url: row.url || ""
    }));
  } catch {
    news = [];
  }

  if (!news.length && marketNews.length) {
    const terms = keyword
      .split(/\s+/)
      .map((term) => term.trim().toLowerCase())
      .filter(Boolean);
    const matched = terms.length
      ? marketNews.filter((row) =>
          terms.some((term) =>
            `${row.title} ${row.summary}`.toLowerCase().includes(term)
          )
        )
      : marketNews;
    const rest = marketNews.filter((row) => !matched.includes(row));
    const ordered = matched.length ? [...matched, ...rest] : marketNews;
    news = (code ? matched : ordered).slice(0, limit);
  }

  return { code, keyword, announcements, news };
}

async function calendarData() {
  const today = ymd();
  let earnings = await eastDc("RPT_PUBLIC_BS_APPOIN", {
    pageSize: "40",
    sortColumns: "FIRST_APPOINT_DATE",
    sortTypes: "-1",
    filter: `(FIRST_APPOINT_DATE>='${today}')`
  }).catch(async () => {
    const rows = await eastDc("RPT_PUBLIC_BS_APPOIN", {
      pageSize: "40",
      sortColumns: "FIRST_APPOINT_DATE",
      sortTypes: "-1"
    }).catch(() => []);
    return rows.filter((row) => shortDate(row.FIRST_APPOINT_DATE) >= today);
  });
  if (!earnings.length) {
    // No scheduled reports yet: show the latest disclosures instead of an empty tab.
    earnings = await eastDc("RPT_PUBLIC_BS_APPOIN", {
      pageSize: "20",
      sortColumns: "FIRST_APPOINT_DATE",
      sortTypes: "-1"
    }).catch(() => []);
  }
  const ipo = await eastDc("RPTA_APP_IPOAPPLY", {
    pageSize: "40",
    sortColumns: "APPLY_DATE",
    sortTypes: "-1",
    filter: `(APPLY_DATE>='${today}')`
  }).catch(async () => {
    const rows = await eastDc("RPTA_APP_IPOAPPLY", {
      pageSize: "40",
      sortColumns: "APPLY_DATE",
      sortTypes: "-1"
    }).catch(() => []);
    return rows.filter((row) => shortDate(row.APPLY_DATE) >= today);
  });
  const dividends = await eastDc("RPT_SHAREBONUS_DET", {
    pageSize: "40",
    sortColumns: "EX_DIVIDEND_DATE",
    sortTypes: "-1",
    filter: `(EX_DIVIDEND_DATE>='${today}')`
  }).catch(async () => {
    const rows = await eastDc("RPT_SHAREBONUS_DET", {
      pageSize: "40",
      sortColumns: "EX_DIVIDEND_DATE",
      sortTypes: "-1"
    }).catch(() => []);
    return rows.filter((row) => shortDate(row.EX_DIVIDEND_DATE) >= today);
  });

  return {
    asOf: today,
    earnings: earnings.map((row) => ({
      code: String(row.SECURITY_CODE || ""),
      name: row.SECURITY_NAME_ABBR || "",
      reportDate: shortDate(row.REPORT_DATE),
      appointDate: shortDate(row.FIRST_APPOINT_DATE),
      changeDate: shortDate(row.FIRST_CHANGE_DATE),
      actualDate: shortDate(row.ACTUAL_PUBLISH_DATE)
    })),
    ipo: ipo.map((row) => ({
      code: String(row.SECURITY_CODE || ""),
      applyCode: String(row.APPLY_CODE || ""),
      name: row.SECURITY_NAME_ABBR || row.SECURITY_NAME || "",
      applyDate: shortDate(row.APPLY_DATE),
      listingDate: shortDate(row.LISTING_DATE),
      market: row.MARKET_TYPE_NEW || row.TRADE_MARKET || "",
      issuePrice: num(row.ISSUE_PRICE),
      predictPrice: num(row.PREDICT_ISSUE_PRICE)
    })),
    dividends: dividends.map((row) => ({
      code: String(row.SECURITY_CODE || ""),
      name: row.SECURITY_NAME_ABBR || "",
      plan: row.IMPL_PLAN_PROFILE || "",
      noticeDate: shortDate(row.NOTICE_DATE),
      recordDate: shortDate(row.EQUITY_RECORD_DATE),
      exDate: shortDate(row.EX_DIVIDEND_DATE)
    }))
  };
}

async function moneyFlowData() {
  const northUrl =
    "https://push2.eastmoney.com/api/qt/kamt/get?fields1=f1,f2,f3,f4&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63,f64,f65";
  const mainUrl =
    "https://push2.eastmoney.com/api/qt/stock/fflow/kline/get?lmt=0&klt=101&secid=1.000001&fields1=f1,f2,f3,f7&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61,f62,f63";
  const [northText, mainText] = await Promise.all([
    fetchText(northUrl).catch(() => ""),
    fetchText(mainUrl).catch(() => "")
  ]);

  let north = null;
  try {
    north = JSON.parse(northText)?.data || null;
  } catch {
    north = null;
  }
  const sh = (num(north?.hk2sh?.dayNetAmtIn) || 0) * 10000;
  const sz = (num(north?.hk2sz?.dayNetAmtIn) || 0) * 10000;

  let series = [];
  try {
    const rows = JSON.parse(mainText)?.data?.klines || [];
    series = rows
      .map((line) => {
        const parts = String(line).split(",");
        return {
          date: parts[0],
          net: num(parts[1])
        };
      })
      .filter((row) => row.date && row.net != null);
  } catch {
    series = [];
  }
  const last = series[series.length - 1] || null;

  return {
    northbound: {
      sh,
      sz,
      total: sh + sz,
      date: north?.hk2sh?.date2 || north?.hk2sz?.date2 || ""
    },
    main: { net: last?.net ?? null, date: last?.date || "", series: series.slice(-30) }
  };
}

async function sentimentData() {
  const url =
    `${EAST_POOL}/getTopicZDFenBu?` +
    new URLSearchParams({
      ut: POOL_UT,
      dpt: "wz.ztzt",
      date: ymdCompact(),
      _: String(Date.now())
    }).toString();
  const text = await fetchText(url).catch(() => "");
  let fenbu = [];
  let qdate = "";
  try {
    const json = JSON.parse(text);
    qdate = String(json?.data?.qdate || "");
    const groups = json?.data?.fenbu;
    const buckets = new Map();
    (Array.isArray(groups) ? groups : []).forEach((group) => {
      Object.entries(group || {}).forEach(([key, value]) => {
        const bucket = Number(key);
        const count = Number(value);
        if (!Number.isFinite(bucket) || !Number.isFinite(count)) return;
        buckets.set(bucket, (buckets.get(bucket) || 0) + count);
      });
    });
    fenbu = [...buckets.entries()]
      .map(([bucket, count]) => ({ bucket, count }))
      .sort((a, b) => a.bucket - b.bucket);
  } catch {
    fenbu = [];
  }
  return { fenbu, qdate, moneyFlow: await moneyFlowData().catch(() => null) };
}

export async function handleExtraRequest(url, res) {
  if (url.pathname !== "/api/extra") {
    sendJson(res, 404, { error: "Not Found" });
    return;
  }
  if (url.searchParams.get("method") === "OPTIONS") {
    sendJson(res, 204, {});
    return;
  }

  const type = String(url.searchParams.get("type") || "").trim();
  try {
    if (type === "macro") return sendJson(res, 200, await macroData());
    if (type === "news") return sendJson(res, 200, await newsData(url));
    if (type === "calendar") return sendJson(res, 200, await calendarData());
    if (type === "money-flow") return sendJson(res, 200, await moneyFlowData());
    if (type === "sentiment") return sendJson(res, 200, await sentimentData());
    sendJson(res, 400, { error: "未知数据类型" });
  } catch (error) {
    sendJson(res, 502, {
      error: String(error?.message || error).replace(/\s+/g, " ").slice(0, 200)
    });
  }
}
