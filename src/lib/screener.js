/**
 * 选股 / 选基条件解析与本地过滤。
 * 这里只做规则解析，不依赖外部服务，输入后立即能出结果。
 */

const MARKET_WORDS = [
  { re: /(^|\s)(A股|沪深|大A|a股)(\s|$)/, id: "cn", label: "A股" },
  { re: /美股|US|纳斯达克|标普/, id: "us", label: "美股" },
  { re: /港股|恒生/, id: "hk", label: "港股" },
  { re: /日股|日本/, id: "jp", label: "日股" },
  { re: /韩股|韩国/, id: "kr", label: "韩股" }
];

function numberAfter(text, re) {
  const match = String(text || "").match(re);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? value : null;
}

export const SCREEN_PRESETS = [
  {
    id: "value",
    label: "低估值",
    filters: { maxPe: 20, maxPb: 3 },
    sort: { field: "pe", order: "asc" }
  },
  {
    id: "volume",
    label: "近期放量",
    filters: { minVolumeRatio: 1.5, minTurnover: 2 },
    sort: { field: "volumeRatio", order: "desc" }
  },
  {
    id: "strong",
    label: "强势上涨",
    filters: { minChange: 2, minTurnover: 2 },
    sort: { field: "change", order: "desc" }
  },
  {
    id: "bluechip",
    label: "大盘蓝筹",
    filters: { minMarketCap: 500e8, maxPe: 30 },
    sort: { field: "marketCap", order: "desc" }
  },
  {
    id: "dividend",
    label: "高股息近似",
    filters: { maxPe: 18, maxPb: 2.5, minMarketCap: 100e8 },
    sort: { field: "pe", order: "asc" }
  }
];

export function parseScreenQuery(raw) {
  const text = String(raw || "").trim();
  const filters = {};
  const tags = [];
  let marketId = "cn";
  let sort = { field: "change", order: "desc" };

  MARKET_WORDS.forEach((item) => {
    if (item.re.test(text)) {
      marketId = item.id;
      tags.push(item.label);
    }
  });

  if (/低估值|便宜|估值低|低估/.test(text)) {
    filters.maxPe = 20;
    tags.push("PE ≤ 20");
  }
  if (/高股息|股息率|分红高/.test(text)) {
    filters.maxPe = 18;
    filters.maxPb = 2.5;
    filters.minMarketCap = 100e8;
    tags.push("高股息近似：PE ≤ 18、PB ≤ 2.5");
  }
  if (/放量|量能放大/.test(text)) {
    filters.minVolumeRatio = 1.5;
    tags.push("量比 ≥ 1.5");
  }
  if (/缩量/.test(text)) {
    filters.maxVolumeRatio = 0.8;
    tags.push("量比 ≤ 0.8");
  }
  if (/涨停/.test(text)) {
    filters.minChange = 9.8;
    tags.push("接近涨停");
  }
  if (/跌停/.test(text)) {
    filters.maxChange = -9.8;
    tags.push("接近跌停");
  }
  const upChange = numberAfter(
    text,
    /(?:\u6da8\u5e45|\u4e0a\u6da8|\u6da8)(?:\u5927\u4e8e|\u8d85\u8fc7|\u9ad8\u4e8e|\u2265|>)?\s*(\d+(?:\.\d+)?)\s*%/i
  );
  const downChange = numberAfter(
    text,
    /(?:\u8dcc\u5e45|\u4e0b\u8dcc|\u8dcc)(?:\u5927\u4e8e|\u8d85\u8fc7|\u9ad8\u4e8e|\u2265|>)?\s*(\d+(?:\.\d+)?)\s*%/i
  );
  if (upChange != null) {
    filters.minChange = upChange;
    tags.push(`涨幅 ≥ ${upChange}%`);
  } else if (/上涨|强势|红盘/.test(text) && !/跌幅/.test(text)) {
    filters.minChange = 1;
    tags.push("涨幅 ≥ 1%");
  }
  if (downChange != null) {
    filters.maxChange = -Math.abs(downChange);
    tags.push(`跌幅 ≥ ${Math.abs(downChange)}%`);
  } else if (/下跌|弱势|绿盘/.test(text) && !/涨幅/.test(text)) {
    filters.maxChange = -1;
    tags.push("跌幅 ≥ 1%");
  }

  if (/大盘|蓝筹|权重/.test(text)) {
    filters.minMarketCap = 500e8;
    tags.push("总市值 ≥ 500 亿");
  }
  if (/小盘|小市值/.test(text)) {
    filters.maxMarketCap = 100e8;
    tags.push("总市值 ≤ 100 亿");
  }
  if (/中盘/.test(text)) {
    filters.minMarketCap = 100e8;
    filters.maxMarketCap = 500e8;
    tags.push("总市值 100-500 亿");
  }
  if (/主力|资金流入|净流入/.test(text)) {
    filters.minMainNetInflow = 0;
    tags.push("主力净流入");
  }

  const peMax = numberAfter(text, /PE\s*[<≤]\s*(\d+(?:\.\d+)?)/i);
  if (peMax != null) {
    filters.maxPe = peMax;
    tags.push(`PE ≤ ${peMax}`);
  }
  const pbMax = numberAfter(text, /PB\s*[<≤]\s*(\d+(?:\.\d+)?)/i);
  if (pbMax != null) {
    filters.maxPb = pbMax;
    tags.push(`PB ≤ ${pbMax}`);
  }
  const turnover = numberAfter(text, /换手(?:率)?\s*(?:≥|>|大于)?\s*(\d+(?:\.\d+)?)/);
  if (turnover != null) {
    filters.minTurnover = turnover;
    tags.push(`换手率 ≥ ${turnover}%`);
  }
  const amountYi = numberAfter(text, /成交额\s*(?:≥|>|大于)?\s*(\d+(?:\.\d+)?)\s*亿/);
  if (amountYi != null) {
    filters.minAmount = amountYi * 1e8;
    tags.push(`成交额 ≥ ${amountYi} 亿`);
  }
  const capYi = numberAfter(text, /市值\s*(?:≥|>|大于)?\s*(\d+(?:\.\d+)?)\s*亿/);
  if (capYi != null) {
    filters.minMarketCap = capYi * 1e8;
    tags.push(`总市值 ≥ ${capYi} 亿`);
  }

  if (/成交额|成交量大/.test(text)) {
    sort = { field: "amount", order: "desc" };
  } else if (/市值/.test(text)) {
    sort = { field: "marketCap", order: "desc" };
  } else if (/PE|估值/.test(text)) {
    sort = { field: "pe", order: "asc" };
  } else if (/换手/.test(text)) {
    sort = { field: "turnoverRate", order: "desc" };
  } else if (/跌幅/.test(text)) {
    sort = { field: "change", order: "asc" };
  } else if (/涨幅|强势/.test(text)) {
    sort = { field: "change", order: "desc" };
  }

  return { text, marketId, filters, sort, tags };
}

function within(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min == null && max == null;
  if (min != null && n < Number(min)) return false;
  if (max != null && n > Number(max)) return false;
  return true;
}

export function applyStockFilters(rows, filters = {}, keyword = "") {
  const kw = String(keyword || "").trim().toUpperCase();
  return (rows || []).filter((row) => {
    if (kw && !`${row.code || ""} ${row.name || ""}`.toUpperCase().includes(kw)) {
      return false;
    }
    if (!within(row.price, filters.minPrice, filters.maxPrice)) return false;
    if (!within(row.change, filters.minChange, filters.maxChange)) return false;
    const peMin =
      filters.minPe != null ? filters.minPe : filters.maxPe != null ? 0.0001 : null;
    const pbMin =
      filters.minPb != null ? filters.minPb : filters.maxPb != null ? 0.0001 : null;
    if (!within(row.pe, peMin, filters.maxPe)) return false;
    if (!within(row.pb, pbMin, filters.maxPb)) return false;
    if (!within(row.turnoverRate, filters.minTurnover, null)) return false;
    if (!within(row.volumeRatio, filters.minVolumeRatio, filters.maxVolumeRatio)) {
      return false;
    }
    if (!within(row.amount, filters.minAmount, null)) return false;
    if (!within(row.marketCap, filters.minMarketCap, filters.maxMarketCap)) {
      return false;
    }
    if (!within(row.ytdChange, filters.minYtdChange, filters.maxYtdChange)) {
      return false;
    }
    if (!within(row.mainNetInflow, filters.minMainNetInflow, null)) return false;
    return true;
  });
}

export function applyFundFilters(rows, filters = {}, keyword = "") {
  const kw = String(keyword || "").trim().toUpperCase();
  return (rows || []).filter((row) => {
    if (kw && !`${row.code || ""} ${row.name || ""}`.toUpperCase().includes(kw)) {
      return false;
    }
    if (!within(row.nav, filters.minNav, filters.maxNav)) return false;
    if (!within(row.dayChange, filters.minDayChange, filters.maxDayChange)) {
      return false;
    }
    if (!within(row.change, filters.minChange, filters.maxChange)) return false;
    return true;
  });
}

export function sortRows(rows, sort = {}) {
  const field = sort.field || "change";
  const direction = sort.order === "asc" ? 1 : -1;
  return [...(rows || [])].sort((a, b) => {
    const av = Number(a?.[field]);
    const bv = Number(b?.[field]);
    const aOk = Number.isFinite(av);
    const bOk = Number.isFinite(bv);
    if (!aOk && !bOk) return 0;
    if (!aOk) return 1;
    if (!bOk) return -1;
    return (av - bv) * direction;
  });
}

export function humanFilterTags(filters = {}, sort = {}) {
  const tags = [];
  if (filters.maxPe != null) tags.push(`PE ≤ ${filters.maxPe}`);
  if (filters.maxPb != null) tags.push(`PB ≤ ${filters.maxPb}`);
  if (filters.minChange != null) tags.push(`涨幅 ≥ ${filters.minChange}%`);
  if (filters.maxChange != null) tags.push(`涨幅 ≤ ${filters.maxChange}%`);
  if (filters.minVolumeRatio != null) tags.push(`量比 ≥ ${filters.minVolumeRatio}`);
  if (filters.minTurnover != null) tags.push(`换手 ≥ ${filters.minTurnover}%`);
  if (filters.minAmount != null) tags.push(`成交额 ≥ ${(filters.minAmount / 1e8).toFixed(1)} 亿`);
  if (filters.minMarketCap != null) tags.push(`市值 ≥ ${(filters.minMarketCap / 1e8).toFixed(0)} 亿`);
  if (filters.maxMarketCap != null) tags.push(`市值 ≤ ${(filters.maxMarketCap / 1e8).toFixed(0)} 亿`);
  if (filters.minMainNetInflow != null) tags.push("主力净流入");
  if (sort?.field) {
    const labels = {
      change: "涨幅",
      amount: "成交额",
      marketCap: "市值",
      pe: "PE",
      turnoverRate: "换手",
      volumeRatio: "量比"
    };
    tags.push(`按${labels[sort.field] || sort.field}${sort.order === "asc" ? "升序" : "降序"}`);
  }
  return tags;
}
