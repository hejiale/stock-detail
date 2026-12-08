/**
 * 交易时段感知
 *
 * 借鉴 ZhuLinsen/daily_stock_analysis（MIT）的 market_phase 思路：
 * 让模型知道「现在是盘前 / 盘中 / 午休 / 盘后 / 休市」，以及手上的日 K 是不是今天的，
 * 避免盘后还把昨天的收盘价说成盘中，或者把盘中未走完的成交量当全天量能。
 *
 * 时段表为各市场常规交易时间；法定节假日、半日市没有接入交易日历，
 * 因此只负责「本地时间 + 星期几」的判断，节假日由数据新鲜度兜底。
 */

const MARKETS = {
  cn: {
    label: "A股",
    timeZone: "Asia/Shanghai",
    sessions: [
      ["09:15", "09:25", "集合竞价", "auction"],
      ["09:30", "11:30", "上午交易", "open"],
      ["11:30", "13:00", "午间休市", "lunch"],
      ["13:00", "15:00", "下午交易", "open"]
    ]
  },
  hk: {
    label: "港股",
    timeZone: "Asia/Hong_Kong",
    sessions: [
      ["09:00", "09:30", "开市前竞价", "auction"],
      ["09:30", "12:00", "上午交易", "open"],
      ["12:00", "13:00", "午间休市", "lunch"],
      ["13:00", "16:00", "下午交易", "open"],
      ["16:00", "16:10", "收市竞价", "auction"]
    ]
  },
  us: {
    label: "美股",
    timeZone: "America/New_York",
    sessions: [
      ["04:00", "09:30", "盘前交易", "premarket"],
      ["09:30", "16:00", "常规交易", "open"],
      ["16:00", "20:00", "盘后交易", "postmarket"]
    ]
  },
  jp: {
    label: "日股",
    timeZone: "Asia/Tokyo",
    sessions: [
      ["09:00", "11:30", "上午交易", "open"],
      ["11:30", "12:30", "午间休市", "lunch"],
      ["12:30", "15:00", "下午交易", "open"]
    ]
  },
  kr: {
    label: "韩股",
    timeZone: "Asia/Seoul",
    sessions: [["09:00", "15:30", "常规交易", "open"]]
  }
};

const MARKET_BY_PAGE = { cn: "cn", us: "us", hk: "hk", jp: "jp", kr: "kr" };

const MARKET_BY_KEYWORD = [
  [/^cn$/, "cn"],
  [/^(105|106)$/, "us"],
  [/^116$/, "hk"],
  [/^176$/, "jp"],
  [/^177$/, "kr"]
];

const TEXT_MARKET_RULES = [
  [/美股|纳斯达克|标普|道琼斯|纽交所/i, "us"],
  [/港股|恒生|恒指/, "hk"],
  [/日股|日经|东京/, "jp"],
  [/韩股|韩国综合|KOSPI/i, "kr"],
  [/A股|沪深|上证|深证|创业板|科创板|北证/, "cn"]
];

function minutesOf(hhmm) {
  const [h, m] = String(hhmm).split(":").map(Number);
  return h * 60 + m;
}

function readClock(timeZone) {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour12: false,
    weekday: "short",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  });
  const parts = formatter.formatToParts(new Date());
  const get = (type) => parts.find((part) => part.type === type)?.value || "";
  const hour = Number(get("hour")) % 24;
  const minute = Number(get("minute"));
  return {
    weekday: get("weekday"),
    date: `${get("year")}-${get("month")}-${get("day")}`,
    minutes: hour * 60 + minute,
    clock: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`
  };
}

const WEEKDAY_ZH = {
  Mon: "周一",
  Tue: "周二",
  Wed: "周三",
  Thu: "周四",
  Fri: "周五",
  Sat: "周六",
  Sun: "周日"
};

/** 从页面 / 市场号 / 用户问题里推断市场，默认 A 股 */
export function resolveMarket({ page = "", market = null, text = "" } = {}) {
  const pageKey = String(page || "");
  if (pageKey.startsWith("market:")) {
    const id = pageKey.split(":")[1];
    if (MARKET_BY_PAGE[id]) return id;
  }
  if (pageKey.startsWith("watch:") || pageKey.startsWith("fund:")) return "cn";

  if (market != null) {
    const raw = String(market).trim();
    const hit = MARKET_BY_KEYWORD.find(([pattern]) => pattern.test(raw));
    if (hit) return hit[1];
    if (raw === "0" || raw === "1") return "cn";
  }

  const question = String(text || "");
  const byText = TEXT_MARKET_RULES.find(([pattern]) => pattern.test(question));
  return byText ? byText[1] : "cn";
}

/**
 * 计算某个市场当前的交易阶段
 * @returns {{ market: string, label: string, phase: string, phaseLabel: string, trading: boolean, clock: string, weekday: string, date: string }}
 */
export function getMarketPhase({ page = "", market = null, text = "" } = {}) {
  const id = resolveMarket({ page, market, text });
  const config = MARKETS[id] || MARKETS.cn;
  const now = readClock(config.timeZone);

  if (now.weekday === "Sat" || now.weekday === "Sun") {
    return {
      market: id,
      label: config.label,
      phase: "closed",
      phaseLabel: "周末休市",
      trading: false,
      clock: now.clock,
      weekday: WEEKDAY_ZH[now.weekday] || now.weekday,
      date: now.date
    };
  }

  const session = config.sessions.find(
    ([start, end]) =>
      now.minutes >= minutesOf(start) && now.minutes < minutesOf(end)
  );

  if (session) {
    return {
      market: id,
      label: config.label,
      phase: session[3],
      phaseLabel: session[2],
      trading: session[3] === "open" || session[3] === "auction",
      clock: now.clock,
      weekday: WEEKDAY_ZH[now.weekday] || now.weekday,
      date: now.date
    };
  }

  const firstStart = minutesOf(config.sessions[0][0]);
  const lastEnd = minutesOf(config.sessions[config.sessions.length - 1][1]);
  let phase = "postmarket";
  let phaseLabel = "盘后";
  if (now.minutes < firstStart) {
    phase = "premarket";
    phaseLabel = "盘前";
  } else if (now.minutes >= lastEnd) {
    phase = "postmarket";
    phaseLabel = id === "us" ? "盘后" : "已收盘";
  }

  return {
    market: id,
    label: config.label,
    phase,
    phaseLabel,
    trading: false,
    clock: now.clock,
    weekday: WEEKDAY_ZH[now.weekday] || now.weekday,
    date: now.date
  };
}

const PHASE_HINTS = {
  premarket: "还没开盘，最新数据是上一交易日收盘；不要用「今天」描述尚未发生的行情。",
  auction: "正在集合竞价，当日还没有正式成交价；只能用上一交易日数据做参照。",
  open: "正在交易，若数据里出现当日 K 线，那是盘中数据，成交量未走完，不能当作全天量能。",
  lunch: "午间休市，上午数据已定格，不要当成全天。",
  postmarket: "已收盘，当日行情已经定格；可以按收盘口径描述，但不要再说「盘中」。",
  closed: "周末休市，最近的数据是上一交易日收盘。"
};

/**
 * 生成给模型看的时段说明
 * @param {{ page?: string, market?: number|string|null, text?: string, lastBarDate?: string }} input
 */
export function buildMarketClockBlock({
  page = "",
  market = null,
  text = "",
  lastBarDate = ""
} = {}) {
  const phase = getMarketPhase({ page, market, text });
  const lines = [
    `【交易时段】${phase.label} ${phase.clock}（${phase.weekday}），当前处于「${phase.phaseLabel}」。`,
    PHASE_HINTS[phase.phase] || ""
  ].filter(Boolean);

  if (lastBarDate) {
    if (lastBarDate < phase.date) {
      lines.push(
        `数据说明：附带的日 K 最后一根是 ${lastBarDate}，不是今天（${phase.date}），请按「截至 ${lastBarDate} 收盘」的口径描述，不要说成今日行情。`
      );
    } else if (lastBarDate === phase.date && phase.trading) {
      lines.push(
        `数据说明：最后一根 K 线是今天（${lastBarDate}）的盘中数据，成交量未走完，不要与历史全天量能直接比较。`
      );
    }
  }

  return lines.join("\n");
}