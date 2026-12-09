/**
 * 三方行情 / 分时 / K 线接口封装（东方财富、新浪）
 *
 * 引用方式：
 *   <script src="api.js"></script>
 *   之后通过 window.MarketAPI 调用
 *
 * 自选见 watchlist-api.js → window.WatchlistAPI
 *
 * 数据源：
 *   1. 东方财富 push2 / push2delay / push2his（实时报价、分时、日 K；push2 不可达时回退 delay）
 *   2. 新浪财经 hq.sinajs.cn（A 股报价兜底；浏览器常因 Referer 被拒）
 *      及 Market_Center 涨跌榜（东财 delay 对 A 股 f3 常为 "-" 时的榜单兜底）
 *   3. 币安 data-api.binance.vision（虚拟币 USDT 行情 / 日 K；失败回退 api.binance.com）
 *
 * holding 约定：
 *   { name, code, market?, ratio? }
 *   market 为东方财富 secid 前缀：
 *     0=深交所 / 北交所, 1=上交所, 105=纳斯达克, 106=纽交所,
 *     116=港股, 176=日股, 177=韩股,
 *     101=国际期货, 113=上期所, 118=上金所, 122=国际现货/货币贵金属
 *     102=NYMEX 等国际能源期货, 112=ICE 布伦特等, 142=上期能源（INE 原油）
 *     CRYPTO=虚拟币（币安 USDT 交易对，code 为 BTC / ETH 等）
 *     债券：沪/深债与可转债同样用 0/1 市场前缀（代码如 019xxx / 11xxxx / 12xxxx）
 */
(function (global) {
  "use strict";

  /** 东方财富接口常用 ut 参数（公开行情页同款） */
  const EAST_UT = "fa5fd1943c7b386f172d6893dbfba10b";

  /**
   * 实时/分时主机：push2 部分网络会 TLS 中断，delay 作兜底
   * 日 K 主机：push2his 为主，delay 仅作连通性兜底（可能无 klines）
   */
  const EAST_PUSH_HOSTS = [
    "https://push2.eastmoney.com",
    "https://push2delay.eastmoney.com"
  ];
  const EAST_HIS_HOSTS = [
    "https://push2his.eastmoney.com",
    "https://push2delay.eastmoney.com"
  ];
  /** 涨停/跌停池主机 */
  const EAST_POOL_HOSTS = ["https://push2ex.eastmoney.com"];
  /** 涨停/跌停池专用 ut（公开行情页同款） */
  const EAST_POOL_UT = "7eea3edcaed734bea9cbfc24409ed989";

  /** 涨跌幅等保留两位小数 */
  function round2(n) {
    return Math.round(Number(n) * 100) / 100;
  }

  /**
   * fetch 超时信号。AbortSignal.timeout 在部分手机浏览器不可用
   *（Chrome Android <103、Safari <16、部分 WebView）。
   */
  function abortTimeout(ms) {
    const timeoutMs = Math.max(1, Number(ms) || 5000);
    if (
      typeof AbortSignal !== "undefined" &&
      typeof AbortSignal.timeout === "function"
    ) {
      return AbortSignal.timeout(timeoutMs);
    }
    if (typeof AbortController !== "function") return undefined;
    const controller = new AbortController();
    const timer = setTimeout(function () {
      try {
        controller.abort();
      } catch (_) {
        /* ignore */
      }
    }, timeoutMs);
    const signal = controller.signal;
    if (typeof signal.addEventListener === "function") {
      signal.addEventListener("abort", function () {
        clearTimeout(timer);
      });
    }
    return signal;
  }

  /* ------------------------------------------------------------------ */
  /* 本地行情代理                                                        */
  /* ------------------------------------------------------------------ */

  /**
   * 浏览器直连行情源时可能被系统代理 / CORS / Referer 拦截（表现为 Failed to fetch）。
   * npm run dev / node serve.mjs 会在同源提供 /api/market-proxy；
   * 探测到该接口时统一走本地代理，静态托管或代理不可用时仍回退直连。
   */
  const MARKET_PROXY_PATH = "/api/market-proxy";
  const PROXY_HOST_SUFFIXES = [
    "eastmoney.com",
    "sina.com.cn",
    "sinajs.cn",
    "gtimg.cn",
    "newyorkfed.org",
    "binance.vision",
    "binance.com"
  ];
  const nativeFetch =
    typeof global.fetch === "function" ? global.fetch.bind(global) : null;
  let proxyAvailability = null;

  function isProxyTarget(url) {
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return false;
      }
      if (parsed.origin === global.location?.origin) return false;
      const host = parsed.hostname.toLowerCase();
      return PROXY_HOST_SUFFIXES.some(
        (suffix) => host === suffix || host.endsWith("." + suffix)
      );
    } catch (_) {
      return false;
    }
  }

  function proxyIsAvailable() {
    if (proxyAvailability) return proxyAvailability;
    proxyAvailability = nativeFetch(MARKET_PROXY_PATH + "?ping=1", {
      signal: abortTimeout(1500)
    })
      .then((resp) => {
        if (!resp.ok) return false;
        return resp
          .json()
          .then((json) => !!json && json.ok === true)
          .catch(() => false);
      })
      .catch(() => false);
    return proxyAvailability;
  }

  async function fetch(input, init) {
    if (!nativeFetch) return global.fetch(input, init);
    const url = typeof input === "string" ? input : input && input.url;
    if (!url || !isProxyTarget(url) || !(await proxyIsAvailable())) {
      return nativeFetch(input, init);
    }

    const target = MARKET_PROXY_PATH + "?url=" + encodeURIComponent(url);
    let resp;
    try {
      resp = await nativeFetch(target, init);
    } catch (_) {
      return nativeFetch(input, init);
    }
    // 本地代理取不到数据时再直连一次，避免代理本身成为单点故障
    if (resp.status === 502 || resp.status === 504) {
      try {
        if (resp.body) await resp.body.cancel();
      } catch (_) {
        /* ignore */
      }
      return nativeFetch(input, init);
    }
    return resp;
  }

  /** 拼接 query：k=encode(v)&... */
  function buildQuery(params) {
    return Object.keys(params)
      .map((k) => encodeURIComponent(k) + "=" + encodeURIComponent(params[k]))
      .join("&");
  }

  /**
   * 拼接东财路径+查询串（自动附带 ut、防缓存 _）
   * @param {string} apiPath 如 /api/qt/ulist.np/get
   * @param {Object} params
   */
  function buildEastPath(apiPath, params) {
    const q = buildQuery(params);
    return (
      apiPath +
      "?" +
      q +
      (q ? "&" : "") +
      "ut=" +
      EAST_UT +
      "&_=" +
      Date.now()
    );
  }

  /** 统一 data.diff：数组 / 对象字典 → 数组 */
  function normalizeEastDiff(json) {
    const raw = json?.data?.diff;
    if (Array.isArray(raw)) return raw;
    if (raw && typeof raw === "object") return Object.values(raw);
    return [];
  }

  /** clist 是否含可用涨跌幅（push2delay 对 A 股常返回 f3="-"） */
  function eastClistHasValidChange(json) {
    return normalizeEastDiff(json).some(
      (item) =>
        item &&
        item.f3 != null &&
        item.f3 !== "-" &&
        !Number.isNaN(Number(item.f3))
    );
  }

  /**
   * 东财 push2 有 IP 级限流：短时间并发过多会被直接断开连接。
   * 所有东财行情请求统一排队，并保留最小间隔。
   */
  const EAST_REQUEST_MIN_GAP_MS = 300;
  let eastRequestQueue = Promise.resolve();
  let eastLastRequestAt = 0;

  /**
   * 东财主机熔断：某主机网络失败 / 返回非 2xx 后，短时间内直接跳过，
   * 避免每次请求都逐个重试死主机（push2 被断开时回退仍会等待）。
   */
  const EAST_HOST_DOWN_TTL_MS = 15000;
  const eastHostDownUntil = new Map();

  function markEastHostDown(host, ttlMs = EAST_HOST_DOWN_TTL_MS) {
    try {
      const until = Math.max(
        Number(eastHostDownUntil.get(host)) || 0,
        Date.now() + ttlMs
      );
      eastHostDownUntil.set(host, until);
    } catch (_) {
      /* ignore */
    }
  }

  function isEastHostDown(host) {
    const until = Number(eastHostDownUntil.get(host)) || 0;
    if (!until) return false;
    if (until <= Date.now()) {
      eastHostDownUntil.delete(host);
      return false;
    }
    return true;
  }

  /** 仅把这些 HTTP 状态视为主机不可用（404/400 等多数为参数问题，不熔断） */
  function isEastHostDownStatus(status) {
    return status === 403 || status === 429 || status >= 500;
  }

  function runEastRequestThrottled(task) {
    const run = eastRequestQueue.then(async () => {
      const wait = EAST_REQUEST_MIN_GAP_MS - (Date.now() - eastLastRequestAt);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
      eastLastRequestAt = Date.now();
      return task();
    });
    eastRequestQueue = run.catch(() => {});
    return run;
  }

  /**
   * 按主机列表依次请求东财 JSON，直到成功
   * @param {string[]} hosts
   * @param {string} pathWithQuery 以 / 开头的路径+查询串
   * @param {(json: any) => boolean} [isValid] 可选校验；不通过则换下一主机
   * @param {number} [timeoutMs] 单次请求超时
   */
  async function fetchEastMoneyJson(hosts, pathWithQuery, isValid, timeoutMs = 5000) {
    const list = hosts || [];
    let aliveHosts = list.filter((host) => !isEastHostDown(host));
    if (!aliveHosts.length && list.length) {
      // 半开探测：冷却期内也给一次机会，东财恢复后尽快可用
      aliveHosts = list.slice();
    }
    if (!aliveHosts.length) {
      throw new Error("行情接口暂不可用");
    }
    let lastError = null;
    for (let i = 0; i < aliveHosts.length; i++) {
      const host = aliveHosts[i];
      try {
        const resp = await runEastRequestThrottled(() =>
          fetch(host + pathWithQuery, {
            headers: { Accept: "application/json" },
            signal: abortTimeout(timeoutMs)
          })
        );
        if (!resp.ok) {
          lastError = new Error("行情接口请求失败");
          if (isEastHostDownStatus(resp.status)) markEastHostDown(host);
          continue;
        }
        const json = await resp.json();
        if (typeof isValid === "function" && !isValid(json)) {
          lastError = new Error("行情接口返回无效数据");
          continue;
        }
        eastHostDownUntil.delete(host);
        return json;
      } catch (err) {
        lastError = err;
        markEastHostDown(host);
      }
    }
    throw lastError || new Error("行情接口请求失败");
  }

  /** 东财 ulist 批量报价 / 市值等 */
  async function fetchEastUlist(secids, fields) {
    const path = buildEastPath("/api/qt/ulist.np/get", {
      fltt: 2,
      fields,
      secids
    });
    return fetchEastMoneyJson(EAST_PUSH_HOSTS, path);
  }

  /**
   * 东财 clist（板块 / 成分股 / 排行）
   * @returns {Promise<{ list: Array, total: number, json: any }>}
   */
  async function fetchEastClist({
    fs,
    fields,
    pn = 1,
    pz = 50,
    po = 1,
    fid = "f3",
    requireValidChange = false,
    hosts = EAST_PUSH_HOSTS,
    timeoutMs = 5000
  }) {
    const path = buildEastPath("/api/qt/clist/get", {
      pn,
      pz,
      po,
      np: 1,
      fltt: 2,
      invt: 2,
      fid,
      fs,
      fields
    });
    const json = await fetchEastMoneyJson(
      hosts,
      path,
      requireValidChange ? eastClistHasValidChange : undefined,
      timeoutMs
    );
    return {
      list: normalizeEastDiff(json),
      total: Number(json?.data?.total) || 0,
      json
    };
  }

  // ---------------------------------------------------------------------------
  // 代码转换
  // ---------------------------------------------------------------------------

  /** 北交所：920 新代码；以及历史 43/83/87、部分 4/8 开头 */
  function isBjCode(code) {
    return /^(920\d{3}|(43|83|87)\d{4}|[48]\d{5})$/.test(code);
  }

  /**
   * 规范化 A 股代码为 6 位数字
   * 支持：002245 / sz002245 / 002245.SZ / 多余位数（取前 6 位）/ 不足 6 位左侧补 0
   */
  function normalizeCnCode(raw) {
    let s = String(raw || "").trim().toUpperCase();
    if (!s) return "";

    s = s.replace(/\.(SH|SZ|BJ|SS|XSHE|XSHG)$/i, "");
    const pref = s.match(/^(SH|SZ|BJ|SS)(.+)$/);
    if (pref) s = pref[2];

    const digits = s.replace(/\D/g, "");
    if (!digits) return "";

    if (digits.length === 6) return digits;
    if (digits.length < 6) return digits.padStart(6, "0");
    // 多输位数时优先取前 6 位（如 00224512 → 002245）
    return digits.slice(0, 6);
  }

  /**
   * 解析 A 股交易所：bj / sh / sz（北交所优先于沪市 9xxxx）
   */
  function resolveCnExchange(code) {
    if (isBjCode(code)) return "bj";
    if (/^(60|68|90)\d{4}$/.test(code) || /^6\d{5}$/.test(code) || /^9\d{5}$/.test(code)) {
      return "sh";
    }
    if (/^(00|30)\d{4}$/.test(code) || /^(0|2|3)\d{5}$/.test(code)) {
      return "sz";
    }
    return "sh";
  }

  /**
   * 推断 A 股东方财富 market，并给出候选顺序（首选 + 兜底）
   * - 上交所(1)：60/68/90 等
   * - 深交所(0)：00/001/002/003/30 等
   * - 北交所(0)：920 及历史 43/83/87 等（东财与深市同用 0）
   */
  function inferCnMarketCandidates(code) {
    const ex = resolveCnExchange(code);
    if (ex === "bj" || ex === "sz") return [0, 1];
    return [1, 0];
  }

  /**
   * 转为新浪行情代码
   * - 美股：gb_nvda
   * - A 股：sh600519 / sz000001 / bj920001
   */
  function toSinaSymbol(holding) {
    const code = holding.code;
    if (isUsHolding(holding)) {
      return "gb_" + code.toLowerCase();
    }
    return resolveCnExchange(code) + code;
  }

  /**
   * 转为腾讯行情代码
   * - A 股：sh600519 / sz000001 / bj920001
   * - 港股：hk00700
   * - 美股：usAAPL
   * - 日股：jp7203
   * - 韩股：kr005930
   */
  function toTencentSymbol(holding) {
    const kind = getMarketKind(holding);
    const code = String(holding.code || "").trim();
    if (!code) return "";
    if (kind === "US") {
      return "us" + code.replace(/\.(O|N|AM|OB)$/i, "").toUpperCase();
    }
    if (kind === "HK") {
      return "hk" + code.replace(/\D/g, "").padStart(5, "0");
    }
    if (kind === "JP") return "jp" + code.replace(/\D/g, "");
    if (kind === "KR") return "kr" + code.replace(/\D/g, "");
    if (kind === "CN") return resolveCnExchange(code) + code;
    return "";
  }

  /** 腾讯返回代码 → 本地代码的候选（去后缀） */
  function tencentRawCodeVariants(holding) {
    const kind = getMarketKind(holding);
    const code = String(holding.code || "").trim();
    if (kind === "US") {
      const base = code.replace(/\.(O|N|AM|OB)$/i, "").toUpperCase();
      return [base, base + ".OQ", base + ".N", base + ".AM", base + ".OB"];
    }
    if (kind === "HK") return [code.replace(/\D/g, "").padStart(5, "0")];
    if (kind === "JP" || kind === "KR") return [code.replace(/\D/g, "")];
    return [code];
  }

  /**
   * 转为东方财富 secid：`{市场}.{代码}`
   * 优先用 holding.market；否则按 A 股代码规则推断
   */
  function toEastSecId(holding) {
    if (holding.market != null) return holding.market + "." + holding.code;
    const ex = resolveCnExchange(holding.code);
    return (ex === "sh" ? "1" : "0") + "." + holding.code;
  }

  /** 市场归类：CN / US / HK / JP / KR / METAL / OIL / CRYPTO */
  function getMarketKind(holding) {
    if (String(holding?.market || "").toUpperCase() === "CRYPTO") return "CRYPTO";
    const m = Number(holding.market);
    if (m === 105 || m === 106) return "US";
    if (m === 116) return "HK";
    if (m === 176) return "JP";
    if (m === 177) return "KR";
    if (m === 101 || m === 113 || m === 118 || m === 122) return "METAL";
    if (m === 102 || m === 112 || m === 142) return "OIL";
    if (m === 0 || m === 1) return "CN";
    if (/[A-Za-z]/.test(String(holding.code || ""))) return "US";
    return "CN";
  }

  /** 是否按美股逻辑处理（含字母代码）；已标明其它市场时不按美股 */
  function isUsHolding(holding) {
    if (String(holding?.market || "").toUpperCase() === "CRYPTO") return false;
    const m = Number(holding.market);
    if (m === 105 || m === 106) return true;
    if (holding.market != null && Number.isFinite(m)) return false;
    return /[A-Za-z]/.test(String(holding.code || ""));
  }

  /** 报价 map 的统一 key（美股代码大小写不一致时用） */
  function quoteKey(code) {
    return String(code).toUpperCase();
  }

  // ---------------------------------------------------------------------------
  // 实时报价
  // ---------------------------------------------------------------------------

  /**
   * 东方财富批量实时报价
   * GET {push2|push2delay}/api/qt/ulist.np/get
   *
   * 请求字段：
   *   f12 代码, f14 名称, f2 最新价, f3 涨跌幅(%), f18 昨收
   *   delay 常出现 f2=0，此时用 f18 作展示价
   *
   * @param {Array} holdings
   * @returns {Promise<Object>} code(大写) -> { name, price, change }
   */
  async function loadEastMoneyQuotes(holdings) {
    const json = await fetchEastUlist(
      holdings.map(toEastSecId).join(","),
      "f12,f14,f2,f3,f18"
    );
    const map = {};
    normalizeEastDiff(json).forEach((item) => {
      if (!item || item.f12 == null || item.f3 == null || item.f3 === "-") return;
      const live = Number(item.f2);
      const prev = Number(item.f18);
      const price =
        !Number.isNaN(live) && live !== 0
          ? live
          : !Number.isNaN(prev) && prev !== 0
            ? prev
            : NaN;
      if (Number.isNaN(price)) return;
      map[String(item.f12).toUpperCase()] = {
        name: item.f14,
        price,
        change: round2(item.f3)
      };
    });
    return map;
  }

  /**
   * 新浪财经实时报价（script JSONP 风格）
   * GET https://hq.sinajs.cn/list={symbols}
   *
   * 会在全局写入 hq_str_{symbol}，加载完成后解析并清理 script。
   *
   * A 股字段：0名称, 1开盘, 2昨收, 3现价, ...
   * 美股 gb_ 字段：1现价, 2涨跌幅%
   *
   * @param {Array} holdings
   * @returns {Promise<Object>} code -> { name, price, change }
   */
  function loadSinaQuotes(holdings, timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      const symbols = holdings.map(toSinaSymbol);
      const list = symbols.join(",");
      const script = document.createElement("script");
      script.charset = "gbk";
      script.src = "https://hq.sinajs.cn/list=" + list + "&_=" + Date.now();

      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("行情请求超时，请检查网络后重试"));
      }, timeoutMs);

      function cleanup() {
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        script.remove();
      }

      script.onload = () => {
        cleanup();
        const map = {};
        holdings.forEach((h, idx) => {
          const symbol = symbols[idx];
          const raw = global["hq_str_" + symbol];
          if (!raw) return;
          const parts = raw.split(",");
          let change;

          if (symbol.startsWith("gb_")) {
            const price = Number(parts[1]);
            const pct = Number(parts[2]);
            if (Number.isNaN(pct)) return;
            change = pct;
            map[h.code.toUpperCase()] = {
              name: parts[0],
              price,
              change: round2(change)
            };
            return;
          }

          const name = parts[0];
          const prev = Number(parts[2]);
          const price = Number(parts[3]);
          if (!prev || Number.isNaN(prev) || Number.isNaN(price)) return;
          change = ((price - prev) / prev) * 100;
          map[h.code] = {
            name,
            price,
            prev,
            change: round2(change)
          };
        });
        resolve(map);
      };

      script.onerror = () => {
        cleanup();
        reject(new Error("行情接口加载失败"));
      };

      document.head.appendChild(script);
    });
  }

  // ---------------------------------------------------------------------------
  // 腾讯行情兜底（东财 push2 被限流/不可达时使用）
  // ---------------------------------------------------------------------------

  const TENCENT_MARKET_META = {
    us: { prefix: "us", defaultMarket: 105 },
    hk: { prefix: "hk", defaultMarket: 116 },
    jp: { prefix: "jp", defaultMarket: 176 },
    kr: { prefix: "kr", defaultMarket: 177 }
  };

  function tencentUsMarket(code) {
    const s = String(code || "").toUpperCase();
    if (s.endsWith(".N")) return 106;
    if (s.endsWith(".AM")) return 107;
    return 105;
  }

  async function fetchTencentQuoteText(symbols) {
    const url =
      "https://qt.gtimg.cn/q=" +
      symbols.join(",") +
      "&_=" +
      Date.now();
    const resp = await fetch(url, {
      headers: { Accept: "text/plain" },
      signal: abortTimeout(6000)
    });
    if (!resp.ok) throw new Error("腾讯行情请求失败");
    if (typeof resp.arrayBuffer === "function") {
      const buf = await resp.arrayBuffer();
      try {
        return new TextDecoder("gbk").decode(buf);
      } catch {
        return new TextDecoder().decode(buf);
      }
    }
    return resp.text();
  }

  function parseTencentQuoteRows(text, marketKind) {
    const meta = TENCENT_MARKET_META[marketKind] || TENCENT_MARKET_META.us;
    const rows = [];
    String(text || "")
      .split(";")
      .forEach((line) => {
        const m = line.match(/v_[^=]+="([^"]*)"/);
        if (!m) return;
        const parts = m[1].split("~");
        if (parts.length < 33) return;
        const rawCode = String(parts[2] || "").trim();
        const price = Number(parts[3]);
        const change = Number(parts[32]);
        if (!rawCode || !Number.isFinite(price) || !Number.isFinite(change)) {
          return;
        }
        let code = rawCode;
        if (marketKind !== "hk") code = rawCode.split(".")[0];
        if (marketKind === "hk") code = code.padStart(5, "0");
        if (marketKind === "us") code = code.toUpperCase();
        const market =
          marketKind === "us"
            ? tencentUsMarket(rawCode)
            : meta.defaultMarket;
        rows.push({
          code,
          name: String(parts[1] || code),
          price,
          change: round2(change),
          market
        });
      });
    return rows;
  }

  function parseTencentSnapshotRows(text) {
    const rows = [];
    String(text || "")
      .split(";")
      .forEach((line) => {
        const m = line.match(/v_[^=]+="([^"]*)"/);
        if (!m) return;
        const parts = m[1].split("~");
        if (parts.length < 33) return;
        const rawCode = String(parts[2] || "").trim();
        const price = Number(parts[3]);
        const prev = Number(parts[4]);
        const open = Number(parts[5]);
        const changeAmt = Number(parts[31]);
        const change = Number(parts[32]);
        if (!rawCode || !Number.isFinite(price) || !Number.isFinite(change)) {
          return;
        }
        const n = (i) => {
          const v = Number(parts[i]);
          return Number.isFinite(v) ? v : null;
        };
        rows.push({
          rawCode,
          name: String(parts[1] || rawCode),
          price,
          prev: Number.isFinite(prev) ? prev : null,
          open: Number.isFinite(open) ? open : null,
          changeAmt: Number.isFinite(changeAmt) ? changeAmt : null,
          change: round2(change),
          // 以下为 A 股快照字段（其他市场索引不同，仅在 CN 分支使用）
          high: n(33),
          low: n(34),
          volume: n(36),
          amountWan: n(37),
          turnoverRate: n(38),
          pe: n(39),
          floatCap: n(44),
          marketCap: n(45),
          pb: n(46),
          limitUp: n(47),
          limitDown: n(48),
          volumeRatio: n(49),
          avg: n(51)
        });
      });
    return rows;
  }

  /** 腾讯快照批量报价（东财 push2 不通时的通用回退） */
  async function loadTencentQuotes(holdings) {
    const meta = holdings.map((h) => ({ h, symbol: toTencentSymbol(h) }));
    const symbols = meta.filter((m) => m.symbol).map((m) => m.symbol);
    if (!symbols.length) return {};
    const text = await fetchTencentQuoteText(symbols);
    const rows = parseTencentSnapshotRows(text);
    const map = {};
    rows.forEach((row) => {
      const rowBase = row.rawCode
        .replace(/^\./, "")
        .split(".")[0]
        .toUpperCase();
      for (const m of meta) {
        if (!m.symbol) continue;
        const variants = tencentRawCodeVariants(m.h).map((v) =>
          v.replace(/^\./, "").split(".")[0].toUpperCase()
        );
        if (!variants.includes(rowBase)) continue;
        const price = row.price !== 0 ? row.price : row.prev;
        if (price == null || Number.isNaN(price)) continue;
        map[String(m.h.code).toUpperCase()] = {
          name: row.name,
          price,
          change: row.change
        };
        break;
      }
    });
    return map;
  }

  const tencentCuratedRankCache = new Map();
  const TENCENT_CURATED_TTL_MS = 60000;

  async function loadTencentCuratedRank(codes, kind, limit, page, marketKind) {
    const meta = TENCENT_MARKET_META[marketKind];
    if (!meta) throw new Error("未知市场类型");
    const take = Math.max(1, Math.min(100, Number(limit) || 10));
    const pn = Math.max(1, Number(page) || 1);
    let cached = tencentCuratedRankCache.get(marketKind);
    if (!cached || Date.now() - cached.at > TENCENT_CURATED_TTL_MS) {
      const symbols = codes.map((code) => meta.prefix + code);
      const text = await fetchTencentQuoteText(symbols);
      cached = { at: Date.now(), rows: parseTencentQuoteRows(text, marketKind) };
      tencentCuratedRankCache.set(marketKind, cached);
    }
    const rows = cached.rows.slice().sort((a, b) =>
      kind === "losers" ? a.change - b.change : b.change - a.change
    );
    return {
      list: rows.slice((pn - 1) * take, pn * take),
      total: rows.length
    };
  }

  let hkTencentRankCache = { at: 0, rows: null };
  let tencentVarSeq = 0;

  function nextTencentVarName() {
    tencentVarSeq += 1;
    return "list_data_auto_" + tencentVarSeq + "_" + Date.now().toString(36);
  }

  /**
   * 腾讯排行 JSONP（script 标签，可跨域）。
   * varName 由 URL 的 var_name 指定，多个请求并行时互不覆盖。
   */
  function loadJsonpScriptVar(url, varName) {
    return new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.charset = "utf-8";
      script.src = url + "&_=" + Date.now();
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("腾讯行情请求超时"));
      }, 8000);

      function cleanup() {
        clearTimeout(timer);
        script.onload = null;
        script.onerror = null;
        script.remove();
        try {
          delete global[varName];
        } catch {
          global[varName] = undefined;
        }
      }

      script.onload = () => {
        const data = global[varName];
        cleanup();
        resolve(data);
      };
      script.onerror = () => {
        cleanup();
        reject(new Error("腾讯行情加载失败"));
      };
      document.head.appendChild(script);
    });
  }

  async function fetchHkTencentRankRows() {
    const base =
      "https://stock.gtimg.cn/data/hk_rank.php?board=main_all&metric=price&pageSize=2000&order=desc&var_name=";
    const firstVar = nextTencentVarName();
    const first = await loadJsonpScriptVar(
      base + firstVar + "&reqPage=1",
      firstVar
    );
    if (!first?.data || !Array.isArray(first.data.page_data)) {
      throw new Error("腾讯港股列表返回无效");
    }
    const pages = Math.max(1, Number(first.data.page_count) || 1);
    const pageData = first.data.page_data.slice();
    if (pages > 1) {
      const rest = await Promise.all(
        Array.from({ length: pages - 1 }, (_, i) => {
          const varName = nextTencentVarName();
          return loadJsonpScriptVar(
            base + varName + "&reqPage=" + (i + 2),
            varName
          );
        })
      );
      rest.forEach((json) => {
        if (json?.data && Array.isArray(json.data.page_data)) {
          pageData.push(...json.data.page_data);
        }
      });
    }
    return pageData
      .map((row) => {
        const parts = String(row).split("~");
        const code = String(parts[0] || "").padStart(5, "0");
        const name = String(parts[1] || code);
        const price = Number(parts[2]);
        const change = Number(parts[3]);
        if (!code || !Number.isFinite(price) || !Number.isFinite(change)) {
          return null;
        }
        return { code, name, price, change: round2(change), market: 116 };
      })
      .filter(Boolean);
  }

  async function loadHkStockRankFromTencent(kind, limit, page) {
    const take = Math.max(1, Math.min(100, Number(limit) || 10));
    const pn = Math.max(1, Number(page) || 1);
    let rows = hkTencentRankCache.rows;
    if (!rows || Date.now() - hkTencentRankCache.at > 120000) {
      rows = await fetchHkTencentRankRows();
      hkTencentRankCache = { at: Date.now(), rows };
    }
    const sorted = rows.slice().sort((a, b) =>
      kind === "losers" ? a.change - b.change : b.change - a.change
    );
    return {
      list: sorted.slice((pn - 1) * take, pn * take),
      total: sorted.length
    };
  }

  /**
   * 统一实时报价入口（一次只查传入的持仓，由调用方按页传入，不做多页合并）
   * 优先东方财富；失败/空数据则回退新浪。
   *
   * @returns {Promise<Object>} code -> { name, price, change }
   */
  async function loadQuotes(holdings) {
    if (!holdings.length) return {};
    try {
      const map = await loadEastMoneyQuotes(holdings);
      if (Object.keys(map).length) return map;
    } catch (_) {
      // 回退腾讯
    }
    try {
      const map = await loadTencentQuotes(holdings);
      if (Object.keys(map).length) return map;
    } catch (_) {
      // 回退新浪
    }
    return loadSinaQuotes(holdings);
  }

  // ---------------------------------------------------------------------------
  // 分时 / 日 K / 市值
  // ---------------------------------------------------------------------------

  /**
   * 东方财富总市值 / 流通市值
   * ulist 字段：f20 总市值、f21 流通市值（单位：元）
   *
   * @returns {Promise<{ total: number|null, float: number|null, name: string|null }>}
   */
  async function loadStockMarketCap(holding) {
    const json = await fetchEastUlist(toEastSecId(holding), "f12,f14,f20,f21");
    const item = normalizeEastDiff(json)[0];
    if (!item) throw new Error("暂无市值数据");

    const total = Number(item.f20);
    const floatCap = Number(item.f21);
    return {
      total: !Number.isNaN(total) && total > 0 ? total : null,
      float: !Number.isNaN(floatCap) && floatCap > 0 ? floatCap : null,
      name: item.f14 ? String(item.f14) : null
    };
  }

  /** 东财数值字段：有效数字则返回，否则 null */
  function eastNum(v) {
    if (v == null || v === "-" || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  /** A 股涨跌停幅度：ST 5%、创业/科创/北交 20%、主板 10% */
  function cnLimitRatio(code, name) {
    const c = String(code || "");
    const n = String(name || "");
    if (/\*?ST|退/.test(n)) return 0.05;
    if (/^(300|301|688|689|8|4|92)/.test(c)) return 0.2;
    return 0.1;
  }

  function calcCnLimitPrice(preClose, ratio, up) {
    if (preClose == null || !(preClose > 0)) return null;
    const raw = up ? preClose * (1 + ratio) : preClose * (1 - ratio);
    return Math.round(raw * 100) / 100;
  }

  /** 涨跌停价合理性校验（过滤误把代码等字段当价格） */
  function saneLimitPrice(v, preClose) {
    if (v == null || !(v > 0)) return null;
    if (preClose > 0 && (v > preClose * 2.5 || v < preClose * 0.4)) return null;
    return v;
  }

  /**
   * 个股盘口行情（今开/高低/涨跌停/换手/量比/市盈市净/市值等）
   * ulist：f2最新 f3涨跌幅 f4涨跌额 f5成交量(手) f6成交额 f8换手 f9市盈动
   *        f10量比 f15最高 f16最低 f17今开 f18昨收 f20总市值 f21流通市值 f23市净
   * stock/get：f57涨停 f58跌停（异常时按板幅推算）
   *
   * @returns {Promise<Object>}
   */
  async function loadStockQuoteDetail(holding) {
    const secid = toEastSecId(holding);
    const fields =
      "f2,f3,f4,f5,f6,f8,f9,f10,f12,f14,f15,f16,f17,f18,f20,f21,f23";

    const [ulistResult, limitResult] = await Promise.allSettled([
      fetchEastUlist(secid, fields),
      fetchEastMoneyJson(
        EAST_PUSH_HOSTS,
        buildEastPath("/api/qt/stock/get", {
          fltt: 2,
          invt: 2,
          secid,
          fields: "f57,f58"
        })
      )
    ]);

    if (ulistResult.status !== "fulfilled") {
      return loadStockQuoteDetailFromTencent(holding);
    }
    const item = normalizeEastDiff(ulistResult.value)[0];
    if (!item) return loadStockQuoteDetailFromTencent(holding);

    const limitData =
      limitResult.status === "fulfilled" ? limitResult.value?.data : null;

    const price = eastNum(item.f2);
    const prev = eastNum(item.f18);
    const live =
      price != null && price !== 0
        ? price
        : prev != null && prev !== 0
          ? prev
          : null;

    const code = item.f12 != null ? String(item.f12) : holding.code;
    const name = item.f14 ? String(item.f14) : holding.name || null;
    const kind = getMarketKind({ code, market: holding.market });

    let limitUp = saneLimitPrice(eastNum(limitData?.f57), prev);
    let limitDown = saneLimitPrice(eastNum(limitData?.f58), prev);
    if (kind === "CN" && prev != null && (limitUp == null || limitDown == null)) {
      const ratio = cnLimitRatio(code, name);
      if (limitUp == null) limitUp = calcCnLimitPrice(prev, ratio, true);
      if (limitDown == null) limitDown = calcCnLimitPrice(prev, ratio, false);
    }

    return {
      name,
      code,
      price: live,
      change: eastNum(item.f3),
      changeAmt: eastNum(item.f4),
      open: eastNum(item.f17),
      high: eastNum(item.f15),
      low: eastNum(item.f16),
      preClose: prev,
      limitUp,
      limitDown,
      turnoverRate: eastNum(item.f8),
      volumeRatio: eastNum(item.f10),
      volume: eastNum(item.f5),
      amount: eastNum(item.f6),
      pe: eastNum(item.f9),
      pb: eastNum(item.f23),
      marketCap: eastNum(item.f20),
      floatCap: eastNum(item.f21)
    };
  }

  /**
 * 批量盘口详情：一次 ulist 请求补全列表页的成交额 / 换手 / 市盈 / 市值等字段
 * 用于涨跌榜表格的富数据展示（避免每行单独请求）
 *
 * @param {Array<{code:string, market?:number}>} holdings
 * @returns {Promise<Object>} code(大写) -> 盘口字段
 */
  async function loadQuoteDetails(holdings) {
    const list = (Array.isArray(holdings) ? holdings : []).filter(
      (h) => h && h.code
    );
    if (!list.length) return {};

    const fields =
      "f2,f3,f4,f5,f6,f7,f8,f9,f10,f12,f13,f14,f15,f16,f17,f18,f20,f21,f23,f25,f62";
    const secids = Array.from(new Set(list.map(toEastSecId))).join(",");

    try {
      const json = await fetchEastUlist(secids, fields);
      const map = {};
      normalizeEastDiff(json).forEach((item) => {
        if (!item || item.f12 == null) return;
        const code = String(item.f12).toUpperCase();
        map[code] = {
          name: item.f14 ? String(item.f14) : null,
          price: eastNum(item.f2),
          change: eastNum(item.f3),
          changeAmt: eastNum(item.f4),
          volume: eastNum(item.f5),
          amount: eastNum(item.f6),
          amplitude: eastNum(item.f7),
          turnoverRate: eastNum(item.f8),
          pe: eastNum(item.f9),
          volumeRatio: eastNum(item.f10),
          high: eastNum(item.f15),
          low: eastNum(item.f16),
          open: eastNum(item.f17),
          preClose: eastNum(item.f18),
          marketCap: eastNum(item.f20),
          floatCap: eastNum(item.f21),
          pb: eastNum(item.f23),
          ytdChange: eastNum(item.f25),
          mainNetInflow: eastNum(item.f62)
        };
      });
      if (Object.keys(map).length) return map;
    } catch {
      /* 批量 ulist 失败时不再逐只重试：一次失败通常是被限流，逐只会放大等待 */
    }

    return {};
  }

  /** 东财盘口不通时用腾讯快照兜底（字段较少，够基本行情） */
  async function loadStockQuoteDetailFromTencent(holding) {
    const symbol = toTencentSymbol(holding);
    if (!symbol) throw new Error("暂无行情数据");
    const text = await fetchTencentQuoteText([symbol]);
    const row = parseTencentSnapshotRows(text)[0];
    if (!row) throw new Error("暂无行情数据");
    const prev = row.prev != null && row.prev !== 0 ? row.prev : null;
    const price = row.price !== 0 ? row.price : prev;
    if (price == null) throw new Error("暂无行情数据");

    const code = row.rawCode.replace(/^\./, "").split(".")[0];
    const name = row.name || holding.name || code;
    const kind = getMarketKind({ code, market: holding.market });

    let limitUp = null;
    let limitDown = null;
    if (kind === "CN" && prev != null) {
      const ratio = cnLimitRatio(code, name);
      limitUp = calcCnLimitPrice(prev, ratio, true);
      limitDown = calcCnLimitPrice(prev, ratio, false);
    }

    const detail = {
      name,
      code,
      price,
      change: row.change,
      changeAmt: row.changeAmt,
      open: row.open,
      high: null,
      low: null,
      preClose: prev,
      limitUp,
      limitDown,
      turnoverRate: null,
      volumeRatio: null,
      volume: null,
      amount: null,
      pe: null,
      pb: null,
      marketCap: null,
      floatCap: null
    };

    if (kind === "CN") {
      if (row.high != null && row.high !== 0) detail.high = row.high;
      if (row.low != null && row.low !== 0) detail.low = row.low;
      detail.turnoverRate = row.turnoverRate;
      detail.pe = row.pe;
      detail.pb = row.pb;
      detail.volumeRatio = row.volumeRatio;
      if (row.amountWan != null) detail.amount = row.amountWan * 1e4;
      if (row.floatCap != null) detail.floatCap = row.floatCap * 1e8;
      if (row.marketCap != null) detail.marketCap = row.marketCap * 1e8;
      if (row.limitUp != null && row.limitUp > 0) detail.limitUp = row.limitUp;
      if (row.limitDown != null && row.limitDown > 0) {
        detail.limitDown = row.limitDown;
      }

      if (row.volume != null && row.volume !== 0) {
        let shares = row.volume;
        if (
          row.avg != null &&
          row.avg > 0 &&
          detail.amount != null &&
          detail.amount > 0
        ) {
          const estShares = detail.amount / row.avg;
          if (
            Math.abs(row.volume * 100 - estShares) <
            Math.abs(row.volume - estShares)
          ) {
            shares = row.volume * 100;
          }
        }
        detail.volume = Math.round(shares / 100);
      }
    }

    return detail;
  }

  // ---------------------------------------------------------------------------
  // 个股资料（市值 + 财报 + 股东 + 公司信息）
  // ---------------------------------------------------------------------------

  const EAST_DC_WEB = "https://datacenter-web.eastmoney.com/api/data/v1/get";
  const EAST_DC_SEC = "https://datacenter.eastmoney.com/securities/api/data/v1/get";

  function normalizeReportDate(d) {
    return String(d || "").slice(0, 10);
  }

  function numOrNull(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  /** 年报 / 季报（含中报） */
  function classifyPeriod(label, reportType) {
    const s = String(label || "") + " " + String(reportType || "");
    if (/年报|年度|\/FY|\bFY\b/.test(s)) return "annual";
    return "quarter";
  }

  async function fetchDatacenterJson(url) {
    const resp = await fetch(url, { headers: { Accept: "application/json" } });
    if (!resp.ok) throw new Error("财务数据请求失败");
    const json = await resp.json();
    if (json && json.success === false) {
      throw new Error(json.message || "财务数据请求失败");
    }
    return json;
  }

  function buildDatacenterUrl(base, params) {
    return base + "?" + buildQuery(params);
  }

  /** 美股 SECUCODE：纳斯达克 .O / 纽交所 .N */
  function toUsSecuCode(holding) {
    const code = String(holding.code || "").toUpperCase();
    const suffix = Number(holding.market) === 106 ? ".N" : ".O";
    return code + suffix;
  }

  /** 港股 SECUCODE：5 位补零 + .HK */
  function toHkSecuCode(holding) {
    const digits = String(holding.code || "").replace(/\D/g, "");
    if (!digits) return "";
    return digits.padStart(5, "0") + ".HK";
  }

  async function loadCnFinancialReports(code) {
    const filter = '(SECURITY_CODE="' + code + '")';
    const [perfJson, balJson] = await Promise.all([
      fetchDatacenterJson(
        buildDatacenterUrl(EAST_DC_WEB, {
          reportName: "RPT_LICO_FN_CPD",
          columns:
            "SECURITY_CODE,SECURITY_NAME_ABBR,REPORTDATE,DATATYPE,TOTAL_OPERATE_INCOME,PARENT_NETPROFIT,YSTZ,SJLTZ",
          filter,
          pageNumber: "1",
          pageSize: "12",
          sortColumns: "REPORTDATE",
          sortTypes: "-1",
          source: "WEB",
          client: "WEB"
        })
      ),
      fetchDatacenterJson(
        buildDatacenterUrl(EAST_DC_WEB, {
          reportName: "RPT_DMSK_FN_BALANCE",
          columns: "REPORT_DATE,TOTAL_LIABILITIES,TOTAL_ASSETS",
          filter,
          pageNumber: "1",
          pageSize: "12",
          sortColumns: "REPORT_DATE",
          sortTypes: "-1",
          source: "WEB",
          client: "WEB"
        })
      )
    ]);

    const debtRatioMap = {};
    (balJson?.result?.data || []).forEach((row) => {
      const d = normalizeReportDate(row.REPORT_DATE);
      const liab = numOrNull(row.TOTAL_LIABILITIES);
      const assets = numOrNull(row.TOTAL_ASSETS);
      if (d && liab != null && assets && assets > 0) {
        debtRatioMap[d] = round2((liab / assets) * 100);
      }
    });

    const reports = (perfJson?.result?.data || []).map((row) => {
      const date = normalizeReportDate(row.REPORTDATE);
      const label = String(row.DATATYPE || date);
      return {
        date,
        label,
        kind: classifyPeriod(label, ""),
        revenue: numOrNull(row.TOTAL_OPERATE_INCOME),
        profit: numOrNull(row.PARENT_NETPROFIT),
        revenueYoy: numOrNull(row.YSTZ),
        profitYoy: numOrNull(row.SJLTZ),
        debtRatio: debtRatioMap[date] ?? null
      };
    });

    const name = perfJson?.result?.data?.[0]?.SECURITY_NAME_ABBR || null;
    return { name, currency: "CNY", currencyLabel: "人民币", reports };
  }

  async function loadOverseasFinancialReports(secucode, marketKind) {
    const isHk = marketKind === "HK";
    const mainReport = isHk
      ? "RPT_HKF10_FN_GMAININDICATOR"
      : "RPT_USF10_FN_GMAININDICATOR";
    const filter = '(SECUCODE="' + secucode + '")';
    const mainColumns = isHk
      ? "SECUCODE,SECURITY_NAME_ABBR,REPORT_DATE,REPORT_TYPE,REPORT_DATA_TYPE,OPERATE_INCOME,HOLDER_PROFIT,OPERATE_INCOME_YOY,HOLDER_PROFIT_YOY,DEBT_ASSET_RATIO,CURRENCY_ABBR"
      : "SECUCODE,SECURITY_NAME_ABBR,REPORT_DATE,REPORT_TYPE,REPORT_DATA_TYPE,OPERATE_INCOME,PARENT_HOLDER_NETPROFIT,OPERATE_INCOME_YOY,PARENT_HOLDER_NETPROFIT_YOY,DEBT_ASSET_RATIO,CURRENCY_ABBR";

    const mainJson = await fetchDatacenterJson(
      buildDatacenterUrl(EAST_DC_SEC, {
        reportName: mainReport,
        columns: mainColumns,
        filter,
        pageNumber: "1",
        pageSize: "12",
        sortColumns: "REPORT_DATE",
        sortTypes: "-1",
        source: "SECURITIES",
        client: "PC"
      })
    );

    const rows = mainJson?.result?.data || [];
    if (!rows.length) throw new Error("暂无财务数据");

    const currency = String(rows[0].CURRENCY_ABBR || (isHk ? "HKD" : "USD"));
    const currencyLabel =
      currency === "HKD" ? "港元" : currency === "CNY" ? "人民币" : "美元";

    const reports = rows.map((row) => {
      const date = normalizeReportDate(row.REPORT_DATE);
      const label = String(row.REPORT_DATA_TYPE || row.REPORT_TYPE || date);
      return {
        date,
        label,
        kind: classifyPeriod(label, row.REPORT_TYPE),
        revenue: numOrNull(row.OPERATE_INCOME),
        profit: numOrNull(
          isHk ? row.HOLDER_PROFIT : row.PARENT_HOLDER_NETPROFIT
        ),
        revenueYoy: numOrNull(row.OPERATE_INCOME_YOY),
        profitYoy: numOrNull(
          isHk ? row.HOLDER_PROFIT_YOY : row.PARENT_HOLDER_NETPROFIT_YOY
        ),
        debtRatio: numOrNull(row.DEBT_ASSET_RATIO)
      };
    });

    return {
      name: rows[0].SECURITY_NAME_ABBR || null,
      currency,
      currencyLabel,
      reports
    };
  }

  /** 规范化股东变动状态：新进 / 增持 / 减持 / 不变 */
  function normalizeHolderAction(row) {
    const state = String(row.HOLDER_STATE_NEW || row.HOLDER_STATE || "").trim();
    const raw = row.HOLD_NUM_CHANGE;
    const changeNum =
      typeof raw === "number" ? raw : numOrNull(String(raw || "").replace(/,/g, ""));

    let action = state;
    if (!action || action === "null") {
      if (raw === "新进") action = "新进";
      else if (raw === "不变") action = "不变";
      else if (changeNum != null && changeNum > 0) action = "增持";
      else if (changeNum != null && changeNum < 0) action = "减持";
      else action = "--";
    } else if (/新/.test(action)) action = "新进";
    else if (/增/.test(action)) action = "增持";
    else if (/减/.test(action)) action = "减持";
    else if (/不|持平|无变化/.test(action)) action = "不变";

    return {
      action,
      changeRatio: numOrNull(row.CHANGE_RATIO),
      changeShares: changeNum
    };
  }

  /** A 股 emh5 fc：沪 01 / 深北 02 */
  function toEmh5Fc(holding) {
    const code = String(holding.code || "");
    const m = Number(holding.market);
    if (m === 1) return code + "01";
    if (m === 0) return code + "02";
    const ex = resolveCnExchange(code);
    return code + (ex === "sh" ? "01" : "02");
  }

  function cleanCompanyText(v) {
    const s = String(v == null ? "" : v).trim();
    if (!s || s === "--" || s === "null" || s === "undefined") return null;
    return s;
  }

  function formatCompanyDate(v) {
    const s = cleanCompanyText(v);
    return s ? s.slice(0, 10) : null;
  }

  function formatCompanyEmployees(v) {
    const n = numOrNull(v);
    if (n == null) return cleanCompanyText(v);
    return String(Math.round(n));
  }

  /**
   * A 股公司信息（emh5 基本资料，CORS *）
   * @returns {Promise<{ rows: Array<[string,string]>, profile?: string, mainBusiness?: string }>}
   */
  async function loadCnCompanyInfo(holding) {
    const fc = toEmh5Fc(holding);
    const resp = await fetch(
      "https://emh5.eastmoney.com/api/GongSiGaiKuang/GetJiBenZiLiao",
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ fc })
      }
    );
    if (!resp.ok) throw new Error("公司信息请求失败");
    const json = await resp.json();
    if (json?.Status !== 0) {
      throw new Error(json?.Message || "暂无公司信息");
    }
    const row = json?.Result?.JiBenZiLiao;
    if (!row) throw new Error("暂无公司信息");

    const rows = [
      ["公司名称", cleanCompanyText(row.CompanyName)],
      ["所属行业", cleanCompanyText(row.Industry)],
      ["所属概念", cleanCompanyText(row.Block)],
      ["法定代表人", cleanCompanyText(row.Representative)],
      ["董事长", cleanCompanyText(row.Chairman)],
      ["总经理", cleanCompanyText(row.GeneralManager)],
      ["董秘", cleanCompanyText(row.Secretaries)],
      ["成立日期", formatCompanyDate(row.FoundDate)],
      ["注册资本", cleanCompanyText(row.RegisteredCapital)],
      ["员工人数", formatCompanyEmployees(row.Employees)],
      ["省份", cleanCompanyText(row.Provice)],
      ["办公地址", cleanCompanyText(row.OfficeAddress)],
      ["注册地址", cleanCompanyText(row.RegisteredAddress)],
      ["官网", cleanCompanyText(row.Website)],
      ["电话", cleanCompanyText(row.Phone)],
      ["邮箱", cleanCompanyText(row.Email)]
    ].filter(([, v]) => v);

    return {
      rows,
      mainBusiness: cleanCompanyText(row.MainBusiness),
      profile: cleanCompanyText(row.CompRofile)
    };
  }

  /**
   * 港股 / 美股公司信息（东财 F10 ORGPROFILE）
   * @returns {Promise<{ rows: Array<[string,string]>, profile?: string, mainBusiness?: string }>}
   */
  async function loadOverseasCompanyInfo(secucode, marketKind) {
    const isHk = marketKind === "HK";
    const reportName = isHk
      ? "RPT_HKF10_INFO_ORGPROFILE"
      : "RPT_USF10_INFO_ORGPROFILE";
    const json = await fetchDatacenterJson(
      buildDatacenterUrl(EAST_DC_SEC, {
        reportName,
        columns: "ALL",
        filter: '(SECUCODE="' + secucode + '")',
        pageNumber: "1",
        pageSize: "1",
        source: "SECURITIES",
        client: "PC"
      })
    );
    const row = json?.result?.data?.[0];
    if (!row) throw new Error("暂无公司信息");

    const rows = [
      ["公司名称", cleanCompanyText(row.ORG_NAME)],
      ["英文名称", cleanCompanyText(row.ORG_EN_ABBR)],
      ["所属行业", cleanCompanyText(row.BELONG_INDUSTRY)],
      ["所属市场", cleanCompanyText(row.BELONG_MARKET)],
      ["董事长", cleanCompanyText(row.CHAIRMAN)],
      ["公司秘书", cleanCompanyText(row.SECRETARY)],
      ["成立日期", formatCompanyDate(row.FOUND_DATE)],
      ["上市日期", formatCompanyDate(row.LISTING_DATE)],
      ["注册资本", cleanCompanyText(row.REG_CAPITAL)],
      ["员工人数", formatCompanyEmployees(row.EMP_NUM)],
      ["注册地", cleanCompanyText(row.REG_PLACE || row.COUNTRY)],
      ["办公地址", cleanCompanyText(row.ADDRESS)],
      ["注册地址", cleanCompanyText(row.REG_ADDRESS)],
      ["官网", cleanCompanyText(row.ORG_WEB)],
      ["电话", cleanCompanyText(row.ORG_TEL)],
      ["邮箱", cleanCompanyText(row.ORG_EMAIL)],
      ["ISIN", cleanCompanyText(row.ISIN_CODE)]
    ].filter(([, v]) => v);

    return {
      rows,
      mainBusiness: cleanCompanyText(row.MAIN_BUSINESS),
      profile: cleanCompanyText(row.ORG_PROFILE)
    };
  }

  /**
   * A 股前十大股东（最近报告期）+ 加减仓
   * @returns {Promise<{ date: string, list: Array }>}
   */
  async function loadCnTopHolders(code) {
    const json = await fetchDatacenterJson(
      buildDatacenterUrl(EAST_DC_WEB, {
        reportName: "RPT_F10_EH_HOLDERS",
        columns:
          "END_DATE,HOLDER_RANK,HOLDER_NAME,HOLD_NUM,HOLD_NUM_RATIO,HOLD_NUM_CHANGE,CHANGE_RATIO,HOLDER_STATE_NEW,HOLDER_STATE",
        filter: '(SECURITY_CODE="' + code + '")',
        pageNumber: "1",
        pageSize: "30",
        sortColumns: "END_DATE,HOLDER_RANK",
        sortTypes: "-1,1",
        source: "WEB",
        client: "WEB"
      })
    );

    const rows = json?.result?.data || [];
    if (!rows.length) throw new Error("暂无股东数据");

    const latest = normalizeReportDate(rows[0].END_DATE);
    const list = rows
      .filter((r) => normalizeReportDate(r.END_DATE) === latest)
      .slice(0, 10)
      .map((r) => {
        const chg = normalizeHolderAction(r);
        return {
          rank: Number(r.HOLDER_RANK) || 0,
          name: String(r.HOLDER_NAME || "--"),
          ratio: numOrNull(r.HOLD_NUM_RATIO),
          shares: numOrNull(r.HOLD_NUM),
          action: chg.action,
          changeRatio: chg.changeRatio,
          changeShares: chg.changeShares
        };
      });

    if (!list.length) throw new Error("暂无股东数据");
    return { date: latest, list };
  }

  /**
   * 个股资料：市值 + 近年营收/利润/负债率 + 十大股东 + 公司信息
   * @returns {Promise<{
   *   name, code, marketKind, currency, currencyLabel,
   *   marketCap: { total, float },
   *   reports: Array,
   *   holders: { date, list }|null,
   *   company: { rows, profile?, mainBusiness? }|null,
   *   holdersError?: string,
   *   financeError?: string,
   *   companyError?: string
   * }>}
   */
  async function loadStockProfile(holding) {
    const marketKind = getMarketKind(holding);
    const code = String(holding.code || "");

    const mcapPromise = loadStockMarketCap(holding).catch(() => ({
      total: null,
      float: null,
      name: null
    }));

    let financePromise;
    let companyPromise;
    if (marketKind === "CN") {
      financePromise = loadCnFinancialReports(code);
      companyPromise = loadCnCompanyInfo(holding);
    } else if (marketKind === "US") {
      const primary = toUsSecuCode(holding);
      const fallback =
        Number(holding.market) === 106
          ? String(holding.code || "").toUpperCase() + ".O"
          : String(holding.code || "").toUpperCase() + ".N";
      financePromise = loadOverseasFinancialReports(primary, "US").catch((err) => {
        if (fallback === primary) throw err;
        return loadOverseasFinancialReports(fallback, "US");
      });
      companyPromise = loadOverseasCompanyInfo(primary, "US").catch((err) => {
        if (fallback === primary) throw err;
        return loadOverseasCompanyInfo(fallback, "US");
      });
    } else if (marketKind === "HK") {
      const hkCode = toHkSecuCode(holding);
      financePromise = loadOverseasFinancialReports(hkCode, "HK");
      companyPromise = loadOverseasCompanyInfo(hkCode, "HK");
    } else {
      financePromise = Promise.reject(new Error("该市场暂不支持财务数据"));
      companyPromise = Promise.reject(new Error("该市场暂无公司信息"));
    }

    const holdersPromise =
      marketKind === "CN"
        ? loadCnTopHolders(code)
        : Promise.reject(new Error("该市场暂无十大股东数据"));

    const [mcapResult, financeResult, holdersResult, companyResult] =
      await Promise.allSettled([
        mcapPromise,
        financePromise,
        holdersPromise,
        companyPromise
      ]);

    const mcap =
      mcapResult.status === "fulfilled"
        ? mcapResult.value
        : { total: null, float: null, name: null };
    const finance =
      financeResult.status === "fulfilled" ? financeResult.value : null;
    const holders =
      holdersResult.status === "fulfilled" ? holdersResult.value : null;
    const company =
      companyResult.status === "fulfilled" ? companyResult.value : null;

    return {
      name: finance?.name || mcap.name || holding.name || code,
      code,
      marketKind,
      currency: finance?.currency || (marketKind === "CN" ? "CNY" : "USD"),
      currencyLabel:
        finance?.currencyLabel ||
        (marketKind === "CN" ? "人民币" : marketKind === "HK" ? "港元" : "美元"),
      marketCap: {
        total: mcap.total,
        float: mcap.float
      },
      reports: finance?.reports || [],
      holders,
      company,
      holdersError:
        holdersResult.status === "rejected"
          ? holdersResult.reason?.message || "暂无股东数据"
          : null,
      financeError:
        financeResult.status === "rejected"
          ? financeResult.reason?.message || "暂无财务数据"
          : null,
      companyError:
        companyResult.status === "rejected"
          ? companyResult.reason?.message || "暂无公司信息"
          : null
    };
  }

  /**
   * 东方财富当日分时
   * GET {push2|push2delay}/api/qt/stock/trends2/get
   *
   * trends 每项：时间,开盘,现价,最高,最低,成交量,成交额,均价
   *
   * @returns {Promise<{ name, code, preClose, points }>}
   *   points: [{ datetime, time, price, avg, volume }]
   */
  async function loadIntradayTrends(holding, options = {}) {
    // 列表内缩略图数量多，东财分时接口对短时并发很敏感，优先走腾讯更稳
    if (options.preferTencent) {
      return loadIntradayTrendsFromTencent(holding, options);
    }

    const path = buildEastPath("/api/qt/stock/trends2/get", {
      fields1: "f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13",
      fields2: "f51,f52,f53,f54,f55,f56,f57,f58",
      ndays: 1,
      iscr: 0,
      secid: toEastSecId(holding)
    });

    let json;
    try {
      json = await fetchEastMoneyJson(EAST_PUSH_HOSTS, path);
    } catch (_) {
      return loadIntradayTrendsFromTencent(holding, options);
    }
    const data = json?.data;
    if (!data || !Array.isArray(data.trends) || !data.trends.length) {
      throw new Error("暂无当日分时数据");
    }

    const points = data.trends
      .map((row) => {
        const parts = String(row).split(",");
        const price = Number(parts[2]);
        const avg = Number(parts[7]);
        const volume = Number(parts[5]);
        if (Number.isNaN(price)) return null;
        const datetime = parts[0] || "";
        const time = datetime.includes(" ")
          ? datetime.split(" ")[1].slice(0, 5)
          : datetime.slice(-5);
        return {
          datetime,
          time,
          price,
          avg: Number.isNaN(avg) ? null : avg,
          volume: Number.isNaN(volume) ? 0 : volume
        };
      })
      .filter(Boolean);

    if (!points.length) throw new Error("暂无当日分时数据");

    const preClose = Number(data.preClose);
    return {
      name: data.name || holding.name,
      code: data.code || holding.code,
      preClose: Number.isNaN(preClose) ? null : preClose,
      points
    };
  }

  /** 东财分时不通时用腾讯分钟数据兜底 */
  async function loadIntradayTrendsFromTencent(holding, options = {}) {
    const symbol = toTencentSymbol(holding);
    if (!symbol) throw new Error("暂无当日分时数据");
    const url =
      "https://web.ifzq.gtimg.cn/appstock/app/minute/query?code=" +
      encodeURIComponent(symbol) +
      "&_=" +
      Date.now();
    const skipSnapshot = options.skipSnapshot === true;
    const [minuteResp, snapshotText] = await Promise.all([
      fetch(url, {
        headers: { Accept: "application/json" },
        signal: abortTimeout(6000)
      }),
      skipSnapshot
        ? Promise.resolve("")
        : fetchTencentQuoteText([symbol]).catch(() => "")
    ]);
    if (!minuteResp.ok) throw new Error("暂无当日分时数据");
    const json = await minuteResp.json();
    const block = json?.data?.[symbol];
    const rows = block?.data?.data;
    if (!Array.isArray(rows) || !rows.length) {
      throw new Error("暂无当日分时数据");
    }

    const dateRaw = String(block?.data?.date || "").trim();
    const date = /^\d{8}$/.test(dateRaw)
      ? dateRaw.slice(0, 4) +
        "-" +
        dateRaw.slice(4, 6) +
        "-" +
        dateRaw.slice(6, 8)
      : "";
    const points = [];
    rows.forEach((row) => {
      const parts = String(row).split(/\s+/);
      const time = parts[0];
      const price = Number(parts[1]);
      const volume = Number(parts[2]);
      if (!time || time.length < 4 || Number.isNaN(price)) return;
      const hh = time.slice(0, 2);
      const mm = time.slice(2, 4);
      points.push({
        datetime: date ? date + " " + hh + ":" + mm : time,
        time: hh + ":" + mm,
        price,
        avg: null,
        volume: Number.isNaN(volume) ? 0 : volume
      });
    });
    if (!points.length) throw new Error("暂无当日分时数据");

    let preClose = null;
    const snap = parseTencentSnapshotRows(snapshotText)[0];
    if (snap && snap.prev != null && snap.prev !== 0) preClose = snap.prev;

    return {
      name: snap?.name || holding.name || symbol,
      code: holding.code,
      preClose,
      points
    };
  }

  /**
   * 东方财富日 K 线（前复权）
   * GET {push2his|push2delay}/api/qt/stock/kline/get
   *
   * 参数：
   *   klt=101 日线
   *   fqt=1   前复权
   *   lmt=320 最近约 1.2 年交易日（够算近 1 年 / 今年以来）
   *
   * klines 每项：日期,开,收,高,低,成交量,成交额,振幅,涨跌幅,涨跌额,换手率
   *
   * @returns {Promise<{ name, code, klines }>}
   *   klines: [{ date, close, volume }] 升序
   */
  async function loadDailyKlines(holding) {
    const path = buildEastPath("/api/qt/stock/kline/get", {
      fields1: "f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,f13",
      fields2: "f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61",
      klt: 101,
      fqt: 1,
      end: "20500101",
      lmt: 320,
      secid: toEastSecId(holding)
    });

    let json;
    try {
      json = await fetchEastMoneyJson(
        EAST_HIS_HOSTS,
        path,
        (j) => j?.data && Array.isArray(j.data.klines) && j.data.klines.length
      );
    } catch (_) {
      const tencentResult = await loadDailyKlinesFromTencent(holding).catch(
        () => null
      );
      if (tencentResult && tencentResult.klines.length >= 30) {
        return tencentResult;
      }
      if (getMarketKind(holding) === "US") {
        try {
          const klines = await loadSinaUsDailyKlines(holding.code);
          return {
            name: holding.name || holding.code,
            code: holding.code,
            klines
          };
        } catch (_) {
          /* 继续用腾讯结果 */
        }
      }
      if (tencentResult) return tencentResult;
      throw new Error("暂无历史行情");
    }

    const data = json.data;
    const klines = data.klines
      .map((row) => {
        const parts = String(row).split(",");
        const close = Number(parts[2]);
        const volume = Number(parts[5]);
        if (!parts[0] || Number.isNaN(close)) return null;
        return {
          date: parts[0],
          close,
          volume: Number.isNaN(volume) ? 0 : volume
        };
      })
      .filter(Boolean);

    return {
      name: data.name || holding.name,
      code: data.code || holding.code,
      klines
    };
  }

  /** 东财日 K 不通时用腾讯前复权日 K 兜底 */
  async function loadDailyKlinesFromTencent(holding) {
    const symbol = toTencentSymbol(holding);
    if (!symbol) throw new Error("暂无历史行情");
    const url =
      "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=" +
      encodeURIComponent(symbol) +
      ",day,,,320,qfq&_=" +
      Date.now();
    const resp = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: abortTimeout(6000)
    });
    if (!resp.ok) throw new Error("暂无历史行情");
    const json = await resp.json();
    const block = json?.data?.[symbol];
    const rows = block?.qfqday || block?.day;
    if (!Array.isArray(rows) || !rows.length) throw new Error("暂无历史行情");

    const klines = rows
      .map((row) => ({
        date: String(row[0] || ""),
        close: Number(row[2]),
        volume: Number(row[5])
      }))
      .filter((k) => k.date && Number.isFinite(k.close));
    if (!klines.length) throw new Error("暂无历史行情");

    return {
      name: holding.name || symbol,
      code: holding.code,
      klines
    };
  }

  /** 美股日 K 新浪兜底（腾讯对美股只给 1-2 根，东财不通时用） */
  async function loadSinaUsDailyKlines(code, limit = 320) {
    const varName = nextTencentVarName();
    const url =
      "https://stock.finance.sina.com.cn/usstock/api/jsonp.php/var%20" +
      encodeURIComponent(varName) +
      "=/US_MinKService.getDailyK?symbol=" +
      encodeURIComponent(String(code).toUpperCase()) +
      "&___qn=3";
    const rows = await loadJsonpScriptVar(url, varName);
    if (!Array.isArray(rows) || !rows.length) throw new Error("暂无历史行情");
    const klines = rows
      .map((row) => ({
        date: String(row?.d || ""),
        close: Number(row?.c),
        volume: Number(row?.v)
      }))
      .filter((k) => k.date && Number.isFinite(k.close));
    if (!klines.length) throw new Error("暂无历史行情");
    return klines.slice(-limit);
  }

  // ---------------------------------------------------------------------------
  // 基于日 K 的区间涨跌幅工具（非 HTTP，供弹窗区间展示使用）
  // ---------------------------------------------------------------------------

  function parseDate(str) {
    const parts = String(str).split("-").map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function toDateStr(date) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, "0");
    const d = String(date.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  function addMonths(date, months) {
    const d = new Date(date.getTime());
    d.setMonth(d.getMonth() + months);
    return d;
  }

  /** 在升序 klines 中取 date <= targetStr 的最后一根 */
  function findKlineOnOrBefore(klines, targetStr) {
    let best = null;
    for (let i = 0; i < klines.length; i++) {
      if (klines[i].date <= targetStr) best = klines[i];
      else break;
    }
    return best;
  }

  function calcReturnFromBase(last, base) {
    if (!last || !base || !base.close) return null;
    return round2(((last.close - base.close) / base.close) * 100);
  }

  /**
   * 根据日 K 计算区间涨跌幅（%）
   * @returns {{ day, '1m', '3m', '6m', ytd, '1y' }} 值为 number | null
   *   day 需由调用方用分时昨收另行填入
   */
  /** 区间起点日期字符串；无法识别的 range 返回 null */
  function rangeStartDate(lastDateStr, range) {
    if (range === "ytd") return `${String(lastDateStr).slice(0, 4)}-01-01`;
    const months = { "1m": -1, "3m": -3, "6m": -6, "1y": -12 }[range];
    if (months == null) return null;
    return toDateStr(addMonths(parseDate(lastDateStr), months));
  }

  function calcPeriodReturns(klines) {
    const empty = { day: null, "1m": null, "3m": null, "6m": null, ytd: null, "1y": null };
    if (!klines?.length) return empty;

    const last = klines[klines.length - 1];
    const result = { ...empty };

    ["1m", "3m", "6m", "1y"].forEach((key) => {
      const target = rangeStartDate(last.date, key);
      const base = findKlineOnOrBefore(klines, target) || klines[0];
      result[key] = calcReturnFromBase(last, base);
    });

    // 今年以来：优先用上年最后一个交易日收盘
    const ytdStart = rangeStartDate(last.date, "ytd");
    let ytdBase = findKlineOnOrBefore(klines, ytdStart);
    if (!ytdBase) {
      ytdBase = klines.find((k) => k.date >= ytdStart) || klines[0];
    }
    result.ytd = calcReturnFromBase(last, ytdBase);

    return result;
  }

  /** 纯数字代码：去非数字后 pad / 截断至固定长度 */
  function normalizeDigitCode(raw, len, { stripSuffix, fromEnd = false } = {}) {
    let s = String(raw || "").trim();
    if (stripSuffix) s = s.toUpperCase().replace(stripSuffix, "");
    const digits = s.replace(/\D/g, "");
    if (!digits) return "";
    if (digits.length <= len) return digits.padStart(len, "0");
    return fromEnd ? digits.slice(-len) : digits.slice(0, len);
  }

  /** 港股代码：纯数字，左侧补零至 5 位 */
  function normalizeHkCode(raw) {
    return normalizeDigitCode(raw, 5, { stripSuffix: /\.HK$/i, fromEnd: true });
  }

  /** 韩股代码：纯数字，左侧补零至 6 位 */
  function normalizeKrCode(raw) {
    return normalizeDigitCode(raw, 6);
  }

  /**
   * 日股代码：常见 4 位数字（如 7203），亦有字母后缀（如 285A）
   * 去掉 .T / .JP / TYO: 后缀后规范大小写；纯数字左侧补零至 4 位
   */
  function normalizeJpCode(raw) {
    let s = String(raw || "")
      .trim()
      .toUpperCase()
      .replace(/^TYO:/i, "")
      .replace(/\.T$/i, "")
      .replace(/\.JP$/i, "")
      .replace(/\s+/g, "");
    if (!s) return "";
    if (/^\d+$/.test(s)) {
      if (s.length <= 4) return s.padStart(4, "0");
      return s.slice(-4);
    }
    return s;
  }

  /** 用报价接口解析名称；按 markets 顺序尝试 */
  async function resolveFromQuotes(code, markets, ratio, notFoundMsg) {
    for (const market of markets) {
      const quotes = await loadQuotes([{ code, market }]);
      const quote = quotes[quoteKey(code)] || quotes[code];
      if (quote && quote.name) {
        return { name: quote.name, code, market, ratio };
      }
    }
    throw new Error(notFoundMsg);
  }

  /**
   * 根据代码解析股票（名称 + 市场），用于添加自选
   * @param {string} rawCode
   * @param {'CN'|'US'|'HK'|'JP'|'KR'} marketType
   * @returns {Promise<{ name, code, market, ratio }>}
   */
  async function resolveStock(rawCode, marketType) {
    if (!String(rawCode || "").trim()) throw new Error("请输入股票代码");

    if (marketType === "CN") {
      const code = normalizeCnCode(rawCode);
      if (!/^\d{6}$/.test(code)) {
        throw new Error("A股代码应为 6 位数字，如 002245、600519、920001");
      }
      return resolveFromQuotes(
        code,
        inferCnMarketCandidates(code),
        1,
        "未找到该股票，请确认是上交所 / 深交所 / 北交所代码"
      );
    }

    if (marketType === "HK") {
      const code = normalizeHkCode(rawCode);
      if (!/^\d{5}$/.test(code)) {
        throw new Error("港股代码应为数字，如 00700、9988");
      }
      return resolveFromQuotes(code, [116], 1, "未找到该港股，请检查代码");
    }

    if (marketType === "JP") {
      const code = normalizeJpCode(rawCode);
      if (!/^[0-9A-Z]{3,5}$/.test(code)) {
        throw new Error("日股代码如 7203、6758、285A");
      }
      return resolveFromQuotes(code, [176], 1, "未找到该日股，请检查代码");
    }

    if (marketType === "KR") {
      const code = normalizeKrCode(rawCode);
      if (!/^\d{6}$/.test(code)) {
        throw new Error("韩股代码应为 6 位数字，如 005930");
      }
      return resolveFromQuotes(code, [177], 1, "未找到该韩股，请检查代码");
    }

    const code = String(rawCode || "").trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9._\-]{0,9}$/.test(code)) {
      throw new Error("美股代码格式不正确");
    }
    return resolveFromQuotes(code, [105, 106], 5, "未找到该美股，请检查代码");
  }

  /**
   * 截取某区间的日 K（含起点那根）
   * @param {'1m'|'3m'|'6m'|'ytd'|'1y'} range
   */
  function sliceKlinesForRange(klines, range) {
    if (!klines?.length) return [];
    const last = klines[klines.length - 1];
    const targetStr = rangeStartDate(last.date, range);
    if (!targetStr) return klines.slice();

    let startIdx = 0;
    for (let i = 0; i < klines.length; i++) {
      if (klines[i].date <= targetStr) startIdx = i;
      else break;
    }
    return klines.slice(startIdx);
  }

  /**
   * 行业板块归类规则（按顺序匹配，越靠前越优先）
   * 把东财三级细分拢成更易扫读的粗板块
   */
  const CN_INDUSTRY_GROUP_RULES = [
    { name: "半导体", test: /半导体|芯片|集成电路|光刻|晶圆|EDA|先进封装|分立器件|被动元件/ },
    { name: "消费电子", test: /消费电子|品牌消费电子|光学光电子|光学元件|LED/ },
    { name: "电子元件", test: /元件|印制电路板|PCB|电子化学品|其他电子/ },
    { name: "计算机", test: /计算机|软件|IT服务|安防设备|工控|自动化设备|机器人/ },
    { name: "通信", test: /通信|电信运营|运营商/ },
    { name: "传媒互联网", test: /游戏|影视|动漫|广告|媒体|出版|数字媒体|营销代理|电商|互联网/ },
    { name: "贵金属", test: /黄金|白银|贵金属/ },
    { name: "能源金属", test: /锂|钴|镍|锡|锑|稀土|钨|钼|小金属|磁性材料|能源金属|金属新材料/ },
    { name: "工业金属", test: /铜|铝|铅锌|钢铁|普钢|特钢|铁矿|工业金属|有色金属|冶钢|焦炭|焦煤/ },
    { name: "电池储能", test: /电池|储能|电解液|隔膜|正极|负极|锂电|燃料电池|蓄电池/ },
    { name: "光伏", test: /光伏|硅料|硅片|逆变器/ },
    { name: "风电", test: /风电/ },
    { name: "电力设备", test: /电网|电力设备|电机|电源设备|火电设备|综合电力/ },
    { name: "电力公用", test: /电力$|火电|水电|核电|热力|燃气|水务|环保|环境治理|固废|大气/ },
    { name: "石油石化", test: /石油|石化|油服|油气|炼化|炼油|油品/ },
    { name: "煤炭", test: /煤炭|动力煤|煤化工/ },
    { name: "汽车整车", test: /乘用车|商用车|摩托车|电动乘用车|综合乘用车|^汽车$/ },
    { name: "汽车零部件", test: /汽车零部件|汽车电子|底盘|发动机|车身|轮胎|汽车服务|汽车经销|汽车综合/ },
    { name: "家电", test: /家电|冰洗|空调|彩电|厨卫|厨电|照明|冰箱|洗衣机/ },
    { name: "白酒", test: /白酒/ },
    { name: "啤酒饮料", test: /啤酒|饮料|软饮料|其他酒/ },
    { name: "食品加工", test: /乳品|肉制品|调味|零食|休闲食品|烘焙|熟食|粮油|果蔬|保健品|宠物食品|饲料|食品/ },
    { name: "农林牧渔", test: /种植|养殖|畜牧|渔业|水产|林业|农业|农用|农药|农化|种子|饲料|动物保健/ },
    { name: "医药生物", test: /医药|医疗|医美|医院|中药|化学制药|化学制剂|原料药|生物制品|血液|疫苗|体外诊断|诊断服务|药店/ },
    { name: "银行", test: /银行|农商行|城商行/ },
    { name: "非银金融", test: /证券|保险|信托|期货|多元金融|资产管理|租赁/ },
    { name: "房地产", test: /房地产|住宅开发|商业地产|产业地产|物业管理|房产租赁/ },
    { name: "建筑建材", test: /建筑|装修|装饰|房屋建设|基建|工程咨询|水泥|玻璃|玻纤|瓷砖|管材|耐火|建材|装修建材/ },
    { name: "基础化工", test: /化学|化工|氯碱|纯碱|氮肥|磷肥|复合肥|氨纶|涤纶|粘胶|有机硅|氟化工|涂料|炭黑|聚氨酯|胶黏|塑料|橡胶|化纤|农药/ },
    { name: "机械设备", test: /工程机械|机床|专用设备|通用设备|轨交|船舶|能源及重型|仪器仪表|磨具|印刷包装机械|纺织服装设备/ },
    { name: "军工航空", test: /军工|航天|航空装备|航海装备|地面兵装|国防/ },
    { name: "交通运输", test: /航运|港口|机场|航空运输|公路|铁路|物流|快递|仓储|公交|交运/ },
    { name: "商贸零售", test: /零售|百货|超市|贸易|跨境|专业连锁|一般零售|多业态/ },
    { name: "纺织服装", test: /纺织|服装|家纺|印染|棉纺|鞋/ },
    { name: "家居轻工", test: /家居|家具|包装|造纸|纸|文娱用品|文化用品|饰品|包装印刷|印刷$/ },
    { name: "美容护理", test: /化妆品|美容|个护|洗护/ },
    { name: "社会服务", test: /酒店|旅游|景区|教育|体育|人力资源|会展|检测|专业服务/ },
    { name: "综合", test: /^综合|综合Ⅱ|综合Ⅲ/ }
  ];

  function stripIndustryLevelSuffix(name) {
    return String(name || "")
      .replace(/[ⅠⅡⅢI]{1,3}$/u, "")
      .replace(/[ⅠⅡⅢ]$/u, "")
      .trim();
  }

  function resolveIndustryGroupName(rawName) {
    const name = String(rawName || "");
    const base = stripIndustryLevelSuffix(name);
    for (let i = 0; i < CN_INDUSTRY_GROUP_RULES.length; i++) {
      const rule = CN_INDUSTRY_GROUP_RULES[i];
      if (rule.test.test(name) || rule.test.test(base)) return rule.name;
    }
    return base || name;
  }

  /**
   * 把细分行业板块归并成粗板块
   * - 涨跌幅：按成分总市值加权
   * - 点击时可拉子板块成分股
   */
  function groupCnIndustryBoards(boards) {
    const map = new Map();

    (boards || []).forEach((b) => {
      const groupName = resolveIndustryGroupName(b.name);
      let g = map.get(groupName);
      if (!g) {
        g = {
          name: groupName,
          code: b.code,
          change: 0,
          upCount: 0,
          downCount: 0,
          leader: "",
          leaderChange: null,
          mcap: 0,
          weightedChange: 0,
          children: [],
          _bestLeaderChange: -Infinity,
          _repMcap: 0
        };
        map.set(groupName, g);
      }

      const mcap = Number(b.mcap) > 0 ? Number(b.mcap) : 0;
      g.children.push({ code: b.code, name: b.name, mcap, change: b.change || 0 });
      g.upCount += b.upCount || 0;
      g.downCount += b.downCount || 0;
      g.mcap += mcap;
      g.weightedChange += (b.change || 0) * (mcap || 1);

      const preferred =
        stripIndustryLevelSuffix(b.name) === groupName ||
        /Ⅱ$/.test(b.name) ||
        b.name === groupName;
      if (preferred || mcap >= g._repMcap) {
        g.code = b.code;
        g._repMcap = mcap;
      }

      if (
        b.leader &&
        b.leaderChange != null &&
        b.leaderChange > g._bestLeaderChange
      ) {
        g.leader = b.leader;
        g.leaderChange = b.leaderChange;
        g._bestLeaderChange = b.leaderChange;
      }
    });

    return Array.from(map.values())
      .map((g) => {
        const weight = g.mcap > 0 ? g.mcap : g.children.length || 1;
        const change = round2(g.weightedChange / weight);
        const children = g.children
          .slice()
          .sort((a, b) => b.mcap - a.mcap || b.change - a.change);
        return {
          code: g.code,
          name: g.name,
          change,
          upCount: g.upCount,
          downCount: g.downCount,
          leader: g.leader,
          leaderChange: g.leaderChange,
          childCodes: children.map((c) => c.code),
          childCount: children.length,
          childNames: children.map((c) => c.name)
        };
      })
      .sort((a, b) => b.change - a.change);
  }

  /** 新浪板块分类 JSONP（script 标签可跨域；变量名固定，需单飞避免互相覆盖） */
  const sinaBoardVarInflight = new Map();

  function loadSinaBoardVar(url, varName) {
    if (sinaBoardVarInflight.has(varName)) {
      return sinaBoardVarInflight.get(varName);
    }
    const promise = loadJsonpScriptVar(url, varName);
    sinaBoardVarInflight.set(varName, promise);
    const clear = () => sinaBoardVarInflight.delete(varName);
    promise.then(clear, clear);
    setTimeout(clear, 120000);
    return promise;
  }

  function parseSinaBoardRows(data) {
    return Object.values(data || {})
      .map((row) => String(row).split(","))
      .filter((p) => p.length >= 10 && p[0]);
  }

  /** 行业板块新浪兜底（东财 clist 不通时） */
  async function loadCnSectorBoardsFromSina() {
    const data = await loadSinaBoardVar(
      "https://money.finance.sina.com.cn/q/view/newSinaHy.php",
      "S_Finance_bankuai_sinaindustry"
    );
    const boards = parseSinaBoardRows(data).map((p) => {
      const change = Number(p[5]);
      const leaderChange = Number(p[9]);
      return {
        code: String(p[0]),
        name: String(p[1]),
        change: Number.isFinite(change) ? round2(change) : 0,
        mcap: 0,
        upCount: 0,
        downCount: 0,
        leader: p[12] || "",
        leaderChange: Number.isFinite(leaderChange) ? round2(leaderChange) : null
      };
    });
    return groupCnIndustryBoards(
      boards.sort((a, b) => b.change - a.change)
    );
  }

  /** 地域板块新浪兜底（东财 clist 不通时） */
  async function loadCnRegionBoardsFromSina() {
    const data = await loadSinaBoardVar(
      "https://money.finance.sina.com.cn/q/view/newFLJK.php?param=area",
      "S_Finance_bankuai_area"
    );
    return parseSinaBoardRows(data)
      .map((p) => {
        const change = Number(p[5]);
        return {
          code: String(p[0]),
          name: String(p[1]).replace(/板块$/u, ""),
          change: Number.isFinite(change) ? round2(change) : null,
          upCount: 0,
          downCount: 0,
          mcap: 0
        };
      })
      .filter((b) => b.code && b.name)
      .sort((a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity));
  }

  /**
   * A 股行业板块涨跌幅列表（东方财富）
   * GET {push2|push2delay}/api/qt/clist/get  fs=m:90+t:2+f:!50
   * 注意：东财 fs 分隔符须用 +；单页最多约 100 条，需分页。
   *
   * @returns {Promise<Array<{code,name,change,upCount,downCount,leader,leaderChange,childCodes?,childCount?}>>}
   */
  async function loadCnSectorBoards() {
    const fs = "m:90+t:2+f:!50";
    const fields = "f12,f14,f3,f20,f104,f105,f128,f136";
    const pageSize = 100;
    const maxPages = 10;
    const all = [];
    const seen = new Set();

    try {
      for (let pn = 1; pn <= maxPages; pn++) {
        const { list: page, total } = await fetchEastClist({
          fs,
          fields,
          pn,
          pz: pageSize
        });

        if (!page.length) break;

        page.forEach((item) => {
          if (!item || item.f14 == null || item.f3 == null || item.f3 === "-") {
            return;
          }
          const code = String(item.f12 || "");
          if (code && seen.has(code)) return;
          const change = Number(item.f3);
          if (Number.isNaN(change)) return;
          if (code) seen.add(code);
          const leaderChange = Number(item.f136);
          const mcap = Number(item.f20);
          all.push({
            code,
            name: String(item.f14),
            change: round2(change),
            mcap: !Number.isNaN(mcap) && mcap > 0 ? mcap : 0,
            upCount: Number(item.f104) || 0,
            downCount: Number(item.f105) || 0,
            leader: item.f128 && item.f128 !== "-" ? String(item.f128) : "",
            leaderChange: Number.isNaN(leaderChange) ? null : round2(leaderChange)
          });
        });

        if (page.length < pageSize || (total > 0 && all.length >= total)) break;
      }
    } catch (_) {
      /* 东财不通 → 新浪 */
    }

    if (all.length) {
      return groupCnIndustryBoards(all.sort((a, b) => b.change - a.change));
    }
    return loadCnSectorBoardsFromSina();
  }

  /**
   * A 股地域（省）板块列表
   * GET {push2}/api/qt/clist/get  fs=m:90+t:1+f:!50
   * f104 上涨家数, f105 下跌家数, f20 总市值
   *
   * @returns {Promise<Array<{code,name,change,upCount,downCount,mcap}>>}
   */
  async function loadCnRegionBoards() {
    let list;
    try {
      ({ list } = await fetchEastClist({
        fs: "m:90+t:1+f:!50",
        fields: "f12,f14,f3,f20,f104,f105",
        pn: 1,
        pz: 50,
        po: 1,
        fid: "f3"
      }));
    } catch (_) {
      return loadCnRegionBoardsFromSina();
    }

    if (!list || !list.length) {
      return loadCnRegionBoardsFromSina();
    }

    return list
      .map((item) => {
        if (!item || item.f12 == null || item.f14 == null) return null;
        const changeRaw = item.f3;
        const change =
          changeRaw == null || changeRaw === "-"
            ? null
            : Number(changeRaw);
        const mcap = Number(item.f20);
        const name = String(item.f14).replace(/板块$/u, "");
        return {
          code: String(item.f12),
          name,
          change: change == null || Number.isNaN(change) ? null : round2(change),
          upCount: Number(item.f104) || 0,
          downCount: Number(item.f105) || 0,
          mcap: !Number.isNaN(mcap) && mcap > 0 ? mcap : 0
        };
      })
      .filter(Boolean)
      .sort((a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity));
  }

  /**
   * A 股板块成分股涨幅 / 跌幅榜
   * GET {push2}/api/qt/clist/get  fs=b:BK1625+f:!50  fid=f3
   *
   * @param {string|string[]} boardCodeOrCodes 如 BK1625
   * @param {number} [limit=20]
   * @param {"gainers"|"losers"} [kind="gainers"]
   * @returns {Promise<Array<{ code, name, price, change, market }>>}
   */
  /** 新浪板块成分股（node 可以是 new_blhy / gn_hwqc / diyu_650000 等） */
  async function fetchSinaNodeStocks(node, isLosers, num, page) {
    const url =
      "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData" +
      "?page=" +
      page +
      "&num=" +
      num +
      "&sort=changepercent" +
      "&asc=" +
      (isLosers ? 1 : 0) +
      "&node=" +
      encodeURIComponent(node) +
      "&_=" +
      Date.now();
    const resp = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: abortTimeout(8000)
    });
    if (!resp.ok) return [];
    const rows = await resp.json();
    if (!Array.isArray(rows)) return [];
    return rows
      .map((item) => {
        if (!item || item.code == null) return null;
        const change = Number(item.changepercent);
        const price = Number(item.trade);
        if (!Number.isFinite(change)) return null;
        const symbol = String(item.symbol || "");
        return {
          f12: String(item.code),
          f13: symbol.startsWith("sh") ? 1 : 0,
          f14: String(item.name || item.code),
          f2: Number.isFinite(price) ? price : null,
          f3: change
        };
      })
      .filter(Boolean);
  }

  async function loadCnSectorStocks(boardCodeOrCodes, limit = 20, kind = "gainers", page = 1) {
    const rawCodes = (
      Array.isArray(boardCodeOrCodes)
        ? boardCodeOrCodes
        : String(boardCodeOrCodes || "").split(",")
    )
      .map((c) => String(c || "").trim())
      .filter(Boolean);

    if (!rawCodes.length) throw new Error("缺少板块代码");

    const isSinaNode = (c) => /^(new_|hangye_|gn_|diyu_)/i.test(c);
    const eastCodes = rawCodes
      .filter((c) => !isSinaNode(c))
      .map((c) => c.toUpperCase());
    const sinaCodes = rawCodes.filter(isSinaNode);

    const take = Math.max(1, Math.min(50, Number(limit) || 20));
    const pageNum = Math.max(1, Number(page) || 1);
    const isLosers = kind === "losers";
    // 多子板块时多取一些再合并去重，避免漏掉强弱股
    const perBoard =
      rawCodes.length === 1 ? take : Math.min(50, Math.max(take, 30));

    const pages = [];
    if (eastCodes.length) {
      const eastPages = await Promise.all(
        eastCodes.map(async (code) => {
          try {
            const { list } = await fetchEastClist({
              fs: "b:" + code + "+f:!50",
              fields: "f12,f13,f14,f2,f3",
              pn: pageNum,
              pz: perBoard,
              po: isLosers ? 0 : 1
            });
            return list;
          } catch (_) {
            return [];
          }
        })
      );
      pages.push(...eastPages);
    }
    if (sinaCodes.length) {
      const sinaPages = await Promise.all(
        sinaCodes.map((code) =>
          fetchSinaNodeStocks(code, isLosers, perBoard, pageNum)
        )
      );
      pages.push(...sinaPages);
    }

    const seen = new Set();
    const list = [];
    pages.flat().forEach((item) => {
      if (!item || item.f12 == null || item.f3 == null || item.f3 === "-") return;
      const stockCode = String(item.f12);
      if (seen.has(stockCode)) return;
      const change = Number(item.f3);
      if (Number.isNaN(change)) return;
      seen.add(stockCode);
      const price = Number(item.f2);
      const market = item.f13 != null ? Number(item.f13) : null;
      list.push({
        code: stockCode,
        name: String(item.f14 || stockCode),
        price: Number.isNaN(price) || price === 0 ? null : price,
        change: round2(change),
        market: Number.isNaN(market) ? null : market
      });
    });

    return list
      .sort((a, b) => (isLosers ? a.change - b.change : b.change - a.change))
      .slice(0, take);
  }

  /**
   * 按 defs 批量拉指数报价（ulist）
   * @param {Array<{code:string, market:number, name?:string, label?:string}>} defs
   * @param {{ fields?: string, upperCode?: boolean, withBreadth?: boolean }} [opts]
   */
  /** 指数代码 → 腾讯快照代码（东财 push2 不通时兜底） */
  const TENCENT_INDEX_MAP = {
    DJIA: { symbol: "usDJI", raw: "DJI" },
    NDX: { symbol: "usNDX", raw: "NDX" },
    SPX: { symbol: "usINX", raw: "INX" },
    HSI: { symbol: "hkHSI", raw: "HSI" },
    HSCEI: { symbol: "hkHSCEI", raw: "HSCEI" },
    HSTECH: { symbol: "hkHSTECH", raw: "HSTECH" },
    "000001": { symbol: "sh000001", raw: "000001" },
    "399001": { symbol: "sz399001", raw: "399001" },
    "399006": { symbol: "sz399006", raw: "399006" },
    "000688": { symbol: "sh000688", raw: "000688" },
    "899050": { symbol: "bj899050", raw: "899050" }
  };

  /** 腾讯指数快照兜底（无涨跌家数字段） */
  async function loadIndicesFromTencent(defs, opts = {}) {
    const { upperCode = false, withBreadth = false } = opts;
    const meta = defs
      .map((d) => ({ d, ...(TENCENT_INDEX_MAP[String(d.code).toUpperCase()] || {}) }))
      .filter((m) => m.symbol);
    if (!meta.length) return [];
    const symbols = meta.map((m) => m.symbol);
    const text = await fetchTencentQuoteText(symbols);
    const rows = parseTencentSnapshotRows(text);
    const rowByRaw = new Map();
    rows.forEach((row) => {
      rowByRaw.set(
        row.rawCode.replace(/^\./, "").split(".")[0].toUpperCase(),
        row
      );
    });
    return meta
      .map((m) => {
        const row = rowByRaw.get(String(m.raw).toUpperCase());
        if (!row) return null;
        const code = upperCode ? String(m.d.code).toUpperCase() : m.d.code;
        const out = {
          code,
          price: row.price,
          change: row.change,
          market: m.d.market
        };
        if (withBreadth) {
          out.name = row.name || m.d.name || code;
          out.upCount = 0;
          out.downCount = 0;
          out.flatCount = 0;
        }
        if (m.d.name != null) out.name = m.d.name;
        if (m.d.label != null) out.label = m.d.label;
        return out;
      })
      .filter(Boolean);
  }

  async function loadIndicesByDefs(defs, opts = {}) {
    const {
      fields = "f2,f3,f12,f14",
      upperCode = false,
      withBreadth = false
    } = opts;
    let json;
    try {
      json = await fetchEastUlist(
        defs.map((d) => d.market + "." + d.code).join(","),
        fields
      );
    } catch (_) {
      return loadIndicesFromTencent(defs, { upperCode, withBreadth });
    }
    const byCode = new Map();
    normalizeEastDiff(json).forEach((item) => {
      if (!item || item.f12 == null || item.f3 == null || item.f3 === "-") return;
      const change = Number(item.f3);
      const price = Number(item.f2);
      if (Number.isNaN(change)) return;
      let code = String(item.f12);
      if (upperCode) code = code.toUpperCase();
      const entry = {
        code,
        price: Number.isNaN(price) ? null : price,
        change: round2(change)
      };
      if (withBreadth) {
        entry.name = String(item.f14 || item.f12);
        entry.upCount = Number(item.f104) || 0;
        entry.downCount = Number(item.f105) || 0;
        entry.flatCount = Number(item.f106) || 0;
      }
      byCode.set(code, entry);
    });

    if (!byCode.size) {
      return loadIndicesFromTencent(defs, { upperCode, withBreadth });
    }

    return defs
      .map((d) => {
        const key = upperCode ? String(d.code).toUpperCase() : d.code;
        const q = byCode.get(key);
        if (!q) return null;
        const out = { ...q, market: d.market };
        if (d.name != null) out.name = d.name;
        if (d.label != null) out.label = d.label;
        return out;
      })
      .filter(Boolean);
  }

  /**
   * A 股主要市场指数（上交所 / 深交所 / 创业板 / 科创板 / 北交所）
   * GET {push2}/api/qt/ulist.np/get
   * f104 上涨家数, f105 下跌家数, f106 平盘家数
   *
   * @returns {Promise<Array<{code,name,label,market,price,change,upCount,downCount,flatCount}>>}
   */
  async function loadCnIndices() {
    return loadIndicesByDefs(
      [
        { code: "000001", market: 1, label: "上交所" },
        { code: "399001", market: 0, label: "深交所" },
        { code: "399006", market: 0, label: "创业板" },
        { code: "000688", market: 1, label: "科创板" },
        { code: "899050", market: 0, label: "北交所" }
      ],
      {
        fields: "f2,f3,f12,f14,f104,f105,f106",
        withBreadth: true
      }
    );
  }

  /**
   * 市场市场指数 → 成分范围（与指数卡片一一对应）
   * fs 为东财 clist 市场过滤；key 用于人气榜代码筛选
   */
  const CN_INDEX_BOARDS = {
    "000001": { key: "sh", label: "上交所", fs: "m:1+t:2" },
    "399001": { key: "sz", label: "深交所", fs: "m:0+t:6" },
    "399006": { key: "cyb", label: "创业板", fs: "m:0+t:80" },
    "000688": { key: "kcb", label: "科创板", fs: "m:1+t:23" },
    // s:2048：北交所正式挂牌；仅 m:0+t:81 会混入大量新三板，涨跌幅常是虚假极端值
    "899050": { key: "bj", label: "北交所", fs: "m:0+t:81+s:2048" }
  };

  function resolveCnIndexBoard(indexCodeOrKey) {
    const raw = String(indexCodeOrKey || "").trim();
    if (!raw) return null;
    if (CN_INDEX_BOARDS[raw]) return { code: raw, ...CN_INDEX_BOARDS[raw] };
    const byKey = Object.entries(CN_INDEX_BOARDS).find(
      ([, v]) => v.key === raw || v.label === raw
    );
    if (byKey) return { code: byKey[0], ...byKey[1] };
    return null;
  }

  /** 人气榜 sc（如 SH600519）或纯代码是否属于某指数范围 */
  function matchesCnIndexBoard(scOrCode, boardKey) {
    const raw = String(scOrCode || "").trim().toUpperCase();
    const code = normalizeCnCode(/^(SH|SZ|BJ)/.test(raw) ? raw.slice(2) : raw);
    if (!code) return false;
    switch (boardKey) {
      case "sh":
        return /^60\d{4}$/.test(code) && !code.startsWith("688");
      case "sz":
        return /^(000|001|002|003)\d{3}$/.test(code);
      case "cyb":
        return /^(300|301)\d{3}$/.test(code);
      case "kcb":
        return code.startsWith("688");
      case "bj":
        return isBjCode(code);
      default:
        return false;
    }
  }

  function hotScToSecId(sc) {
    const s = String(sc || "").trim().toUpperCase();
    if (s.startsWith("SH")) return "1." + s.slice(2);
    if (s.startsWith("SZ") || s.startsWith("BJ")) return "0." + s.slice(2);
    const code = normalizeCnCode(s);
    if (!code) return "";
    const ex = resolveCnExchange(code);
    return (ex === "sh" ? "1." : "0.") + code;
  }

  /** 东财股吧人气榜一页 */
  async function fetchCnHotRankPage(pageNo = 1, pageSize = 100) {
    const resp = await fetch(
      "https://emappdata.eastmoney.com/stockrank/getAllCurrentList",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          appId: "appId01",
          globalId: "786e4c21-70dc-435a-93bb-38",
          marketType: "",
          pageNo: Math.max(1, Number(pageNo) || 1),
          pageSize: Math.max(1, Math.min(100, Number(pageSize) || 100))
        })
      }
    );
    if (!resp.ok) throw new Error("人气榜请求失败");
    const json = await resp.json();
    const rows = Array.isArray(json?.data) ? json.data : [];
    return rows
      .map((row) => {
        const sc = String(row?.sc || "").toUpperCase();
        if (!sc) return null;
        return {
          sc,
          rank: Number(row.rk) || 0,
          code: normalizeCnCode(sc.replace(/^(SH|SZ|BJ)/, ""))
        };
      })
      .filter((x) => x?.code);
  }

  /**
   * 指数范围内人气股（东财人气榜筛选 + ulist 补行情）
   * @param {string} indexCodeOrKey 指数代码如 000001 / key 如 sh
   * @param {number} [limit=20]
   * @param {number} [page=1] 页码（用于分页加载）
   */
  async function loadCnIndexHotStocks(indexCodeOrKey, limit = 20, page = 1) {
    const board = resolveCnIndexBoard(indexCodeOrKey);
    if (!board) throw new Error("未知市场指数");
    const take = Math.max(1, Math.min(50, Number(limit) || 20));
    const pageNum = Math.max(1, Number(page) || 1);

    const picked = [];
    const seen = new Set();
    // 根据页码计算起始位置
    const startIdx = (pageNum - 1) * take;
    const endIdx = pageNum * take;
    let fetchPage = 1;
    let totalFetched = 0;

    for (; fetchPage <= 20 && picked.length < endIdx; fetchPage++) {
      const rows = await fetchCnHotRankPage(fetchPage, 100);
      if (!rows.length) break;
      for (const row of rows) {
        if (!matchesCnIndexBoard(row.sc, board.key)) continue;
        if (seen.has(row.code)) continue;
        seen.add(row.code);
        totalFetched++;
        if (totalFetched > startIdx && totalFetched <= endIdx) {
          picked.push(row);
        }
        if (picked.length >= take) break;
      }
      if (picked.length >= take) break;
      if (rows.length < 100) break;
    }
    if (!picked.length) return [];

    const secids = picked
      .map((r) => hotScToSecId(r.sc))
      .filter(Boolean)
      .join(",");
    const json = await fetchEastUlist(secids, "f2,f3,f12,f13,f14");
    const byCode = new Map();
    normalizeEastDiff(json).forEach((item) => {
      if (!item?.f12) return;
      byCode.set(String(item.f12), item);
    });

    return picked
      .map((row) => {
        const q = byCode.get(row.code);
        const price = q ? Number(q.f2) : NaN;
        const changeRaw = q?.f3;
        const change =
          changeRaw == null || changeRaw === "-"
            ? null
            : Number(changeRaw);
        const market = q?.f13 != null ? Number(q.f13) : null;
        return {
          code: row.code,
          name: String(q?.f14 || row.code),
          price: Number.isNaN(price) || price === 0 ? null : price,
          change:
            change == null || Number.isNaN(change) ? null : round2(change),
          market: Number.isNaN(market) ? null : market,
          hotRank: row.rank
        };
      });
  }

  /**
   * 指数范围内实时日涨跌幅榜（clist fid=f3）
   * @param {string} indexCodeOrKey
   * @param {number} [limit=20]
   * @param {"gainers"|"losers"} [kind="gainers"]
   * @param {number} [page=1]
   */
  async function loadCnIndexDayRank(indexCodeOrKey, limit = 20, kind = "gainers", page = 1) {
    const board = resolveCnIndexBoard(indexCodeOrKey);
    if (!board) throw new Error("未知市场指数");
    const take = Math.max(1, Math.min(50, Number(limit) || 20));
    const pageNum = Math.max(1, Number(page) || 1);
    const isLosers = kind === "losers";
    const { list } = await fetchEastClist({
      fs: board.fs,
      fields: "f12,f13,f14,f2,f3",
      pn: pageNum,
      pz: Math.min(100, Math.max(take * 2, 30)),
      po: isLosers ? 0 : 1,
      fid: "f3"
    });

    return list
      .map((item) => {
        if (!item || item.f12 == null || item.f3 == null || item.f3 === "-") {
          return null;
        }
        const change = Number(item.f3);
        if (Number.isNaN(change)) return null;
        const price = Number(item.f2);
        const market = item.f13 != null ? Number(item.f13) : null;
        return {
          code: String(item.f12),
          name: String(item.f14 || item.f12),
          price: Number.isNaN(price) || price === 0 ? null : price,
          change: round2(change),
          market: Number.isNaN(market) ? null : market
        };
      })
      .filter(Boolean)
      .sort((a, b) => (isLosers ? a.change - b.change : b.change - a.change))
      .slice(0, take);
  }

  /**
   * 指数范围内总市值榜（clist fid=f20）
   * @param {string} indexCodeOrKey
   * @param {number} [limit=20]
   * @param {number} [page=1]
   */
  async function loadCnIndexMarketCapRank(indexCodeOrKey, limit = 20, page = 1) {
    const board = resolveCnIndexBoard(indexCodeOrKey);
    if (!board) throw new Error("未知市场指数");
    const take = Math.max(1, Math.min(50, Number(limit) || 20));
    const pageNum = Math.max(1, Number(page) || 1);
    const { list } = await fetchEastClist({
      fs: board.fs,
      fields: "f12,f13,f14,f2,f3,f20",
      pn: pageNum,
      pz: Math.min(100, Math.max(take * 2, 30)),
      po: 1,
      fid: "f20"
    });

    return list
      .map((item) => {
        if (!item || item.f12 == null || item.f20 == null || item.f20 === "-") {
          return null;
        }
        const marketCap = Number(item.f20);
        if (Number.isNaN(marketCap) || marketCap <= 0) return null;
        const price = Number(item.f2);
        const dayChange =
          item.f3 == null || item.f3 === "-" ? null : Number(item.f3);
        const market = item.f13 != null ? Number(item.f13) : null;
        return {
          code: String(item.f12),
          name: String(item.f14 || item.f12),
          price: Number.isNaN(price) || price === 0 ? null : price,
          change:
            dayChange == null || Number.isNaN(dayChange)
              ? null
              : round2(dayChange),
          marketCap,
          market: Number.isNaN(market) ? null : market
        };
      })
      .filter(Boolean)
      .sort((a, b) => b.marketCap - a.marketCap)
      .slice(0, take);
  }

  /**
   * 按涨跌幅排序的 clist，统计涨 / 跌家数（二分定位分界页）
   * @param {string} fs
   * @param {0|1} po 1=降序统计上涨，0=升序统计下跌
   */
  async function countMarketSide(fs, po) {
    const pz = 100;
    const wantUp = po === 1;
    const first = await fetchEastClist({
      fs,
      fields: "f3",
      pn: 1,
      pz,
      po,
      fid: "f3"
    });
    const total = first.total || 0;
    if (!total || !first.list.length) return { count: 0, total };

    function sideMatch(raw) {
      if (raw == null || raw === "-") return false;
      const c = Number(raw);
      if (Number.isNaN(c)) return false;
      return wantUp ? c > 0 : c < 0;
    }

    if (!sideMatch(first.list[0].f3)) return { count: 0, total };

    const pages = Math.ceil(total / pz);
    let left = 1;
    let right = pages;
    let lastMatchPage = 1;

    while (left <= right) {
      const mid = (left + right) >> 1;
      const pack =
        mid === 1
          ? first
          : await fetchEastClist({
              fs,
              fields: "f3",
              pn: mid,
              pz,
              po,
              fid: "f3"
            });
      const head = pack.list[0]?.f3;
      if (sideMatch(head)) {
        lastMatchPage = mid;
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }

    let count = (lastMatchPage - 1) * pz;
    const boundary =
      lastMatchPage === 1
        ? first
        : await fetchEastClist({
            fs,
            fields: "f3",
            pn: lastMatchPage,
            pz,
            po,
            fid: "f3"
          });
    for (let i = 0; i < boundary.list.length; i++) {
      if (sideMatch(boundary.list[i].f3)) count += 1;
      else break;
    }
    return { count, total };
  }

  /**
   * 全市场实时涨跌家数
   * @param {string} fs 如 m:177 / m:105,m:106,m:107
   * @returns {Promise<{up:number,down:number,flat:number,total:number}>}
   */
  async function loadMarketBreadth(fs) {
    const [upSide, downSide] = await Promise.all([
      countMarketSide(fs, 1),
      countMarketSide(fs, 0)
    ]);
    const total = Math.max(upSide.total || 0, downSide.total || 0);
    const up = upSide.count || 0;
    const down = downSide.count || 0;
    const flat = Math.max(0, total - up - down);
    return { up, down, flat, total };
  }

  /** 非 A 股各市场全量标的 fs（与各自涨跌家数口径保持一致） */
  const MARKET_BREADTH_FS = {
    us: "m:105,m:106,m:107",
    hk: "m:116+t:3,m:116+t:4",
    jp: "m:176",
    kr: "m:177"
  };

  /** A 股三大市场指数 secid：上证 / 深证 / 北证（东财成交额与涨跌家数兜底） */
  const CN_MARKET_INDEX_SECIDS = ["1.000001", "0.399001", "0.899050"];

  /**
   * A 股全市场涨跌分布（东财涨跌停集群）
   * 返回 { fenbu: [{ "-1": 1465 }, ...], qdate: "20261126" }
   * 桶按整数涨跌幅划分（每桶 1%，±11 表示 > |10.5%|）；qdate 为最近交易日
   */
  async function loadCnChangeDistribution() {
    const path =
      "/getTopicZDFenBu?" +
      buildQuery({
        ut: EAST_POOL_UT,
        dpt: "wz.ztzt",
        date: chinaDateYmd(),
        _: Date.now()
      });
    const json = await fetchEastMoneyJson(EAST_POOL_HOSTS, path, undefined, 6000);
    const fenbu = json?.data?.fenbu;
    return {
      fenbu: Array.isArray(fenbu) ? fenbu : [],
      qdate: String(json?.data?.qdate || "")
    };
  }

  /** 从涨跌分布桶统计全市场上涨 / 下跌 / 平盘家数 */
  function breadthFromDistribution(fenbu) {
    let up = 0;
    let down = 0;
    let flat = 0;
    (fenbu || []).forEach((group) => {
      Object.keys(group || {}).forEach((key) => {
        const bucket = Number(key);
        const n = Number(group[key]) || 0;
        if (!n || !Number.isFinite(bucket)) return;
        if (bucket > 0) up += n;
        else if (bucket < 0) down += n;
        else flat += n;
      });
    });
    return { up, down, flat, total: up + down + flat };
  }

  /**
   * 腾讯指数快照成交额（单位：万元）求和：上证 + 深证 + 北证 → 元
   * 用于全市场成交额，push2 不可达时仍可用
   */
  async function loadCnAmountFromTencent() {
    const text = await fetchTencentQuoteText(["sh000001", "sz399001", "bj899050"]);
    const rows = parseTencentSnapshotRows(text);
    let amount = 0;
    rows.forEach((row) => {
      const wan = Number(row.amountWan);
      if (Number.isFinite(wan) && wan > 0) amount += wan * 10000;
    });
    return amount > 0 ? amount : null;
  }

  /** 东财三大指数汇总：成交额 + 涨跌家数（成交额 / 涨跌家数兜底） */
  async function loadCnIndexSummary() {
    const json = await fetchEastUlist(
      CN_MARKET_INDEX_SECIDS.join(","),
      "f2,f3,f6,f12,f14,f104,f105,f106"
    );
    const byCode = new Map(
      normalizeEastDiff(json)
        .filter((item) => item?.f12 != null)
        .map((item) => [String(item.f12), item])
    );
    const hasMainIndexes = byCode.has("000001") || byCode.has("399001");
    if (!hasMainIndexes) return null;

    let amount = 0;
    let up = 0;
    let down = 0;
    let flat = 0;
    let hasBreadth = false;
    CN_MARKET_INDEX_SECIDS.forEach((secid) => {
      const item = byCode.get(secid.split(".")[1]);
      const amt = eastNum(item?.f6);
      if (amt != null && amt > 0) amount += amt;
      if (eastNum(item?.f104) != null || eastNum(item?.f105) != null) {
        hasBreadth = true;
        up += eastNum(item?.f104) || 0;
        down += eastNum(item?.f105) || 0;
        flat += eastNum(item?.f106) || 0;
      }
    });

    return {
      amount: amount > 0 ? amount : null,
      up: hasBreadth ? up : null,
      down: hasBreadth ? down : null,
      flat: hasBreadth ? flat : null,
      total: hasBreadth ? up + down + flat : null
    };
  }

  /** 全市场涨停 / 跌停家数（东财涨停池 / 跌停池总数，失败返回 null） */
  async function loadCnLimitCounts(date) {
    const poolDate = /^\d{8}$/.test(String(date || "")) ? String(date) : chinaDateYmd();
    const [zt, dt] = await Promise.allSettled([
      fetchEastMoneyJson(
        EAST_POOL_HOSTS,
        buildPoolPath("/getTopicZTPool", poolDate, "fbt:asc"),
        undefined,
        6000
      ),
      fetchEastMoneyJson(
        EAST_POOL_HOSTS,
        buildPoolPath("/getTopicDTPool", poolDate, "fund:asc"),
        undefined,
        6000
      )
    ]);
    return {
      limitUp:
        zt.status === "fulfilled" ? Number(zt.value?.data?.tc) || 0 : null,
      limitDown:
        dt.status === "fulfilled" ? Number(dt.value?.data?.tc) || 0 : null
    };
  }

  /** 从榜单页取涨跌幅最高（或最低）的标的作为领涨 / 领跌 */
  function extremeRankItem(list, highest = true) {
    let best = null;
    (list || []).forEach((item) => {
      if (!item || item.f12 == null) return;
      const change = eastNum(item.f3);
      if (change == null) return;
      if (!best || (highest ? change > best.change : change < best.change)) {
        best = {
          code: String(item.f12),
          name: String(item.f14 || item.f12),
          change: round2(change),
          price: eastNum(item.f2)
        };
      }
    });
    return best;
  }

  /**
   * A 股全市场概览：涨跌家数、总成交额、涨停 / 跌停家数
   * 只用聚合接口（涨跌分布 + 腾讯指数成交额 + 涨跌停池），无需逐页拉全量个股。
   */
  async function loadCnMarketOverview() {
    // 成交额优先腾讯（push2 不可达时仍可用），失败再回退东财指数汇总
    const amountTask = (async () => {
      try {
        const tencentAmount = await loadCnAmountFromTencent();
        if (tencentAmount != null) return { amount: tencentAmount };
      } catch (_) {
        /* 腾讯不可用 → 东财兜底 */
      }
      return loadCnIndexSummary();
    })();

    const [distResult, amountResult] = await Promise.allSettled([
      loadCnChangeDistribution(),
      amountTask
    ]);

    const distInfo = distResult.status === "fulfilled" ? distResult.value : null;
    const dist = distInfo?.fenbu || [];

    // 涨跌停池按涨跌分布返回的最近交易日取数（周末/节假日才不会显示 0 家）
    const [limitsResult] = await Promise.allSettled([
      loadCnLimitCounts(distInfo?.qdate || chinaDateYmd())
    ]);

    const out = {
      up: null,
      down: null,
      flat: null,
      total: null,
      amount: null,
      limitUp: null,
      limitDown: null,
      leader: null
    };

    if (dist.length) {
      const breadth = breadthFromDistribution(dist);
      if (breadth.total) {
        out.up = breadth.up;
        out.down = breadth.down;
        out.flat = breadth.flat;
        out.total = breadth.total;
      }
    }

    if (amountResult.status === "fulfilled" && amountResult.value) {
      const summary = amountResult.value;
      if (summary.amount != null) out.amount = summary.amount;
      // 涨跌分布不可用时，用三大指数自带的涨跌家数兜底
      if (out.up == null && summary.total) {
        out.up = summary.up;
        out.down = summary.down;
        out.flat = summary.flat;
        out.total = summary.total;
      }
    }

    if (limitsResult.status === "fulfilled" && limitsResult.value) {
      out.limitUp = limitsResult.value.limitUp;
      out.limitDown = limitsResult.value.limitDown;
    }

    return out;
  }

  /**
   * 全市场概览统计（整个市场，而非当前页）
   * - A 股：涨跌家数 / 总成交额 / 涨停跌停家数
   * - 美股 / 港股 / 日股 / 韩股：涨跌家数 / 领涨股（无涨跌停与全市场成交额聚合源）
   *
   * @param {"cn"|"us"|"hk"|"jp"|"kr"} [marketId="cn"]
   * @returns {Promise<{up:number|null,down:number|null,flat:number|null,total:number|null,amount:number|null,limitUp:number|null,limitDown:number|null,leader:object|null}>}
   */
  async function loadMarketOverview(marketId = "cn") {
    if (marketId === "cn") return loadCnMarketOverview();

    const fs = MARKET_BREADTH_FS[marketId];
    if (!fs) throw new Error("未知市场");

    const [breadthResult, topResult] = await Promise.allSettled([
      loadMarketBreadth(fs),
      fetchEastClist({
        fs,
        fields: "f2,f3,f12,f14",
        pn: 1,
        pz: 1,
        po: 1,
        fid: "f3",
        timeoutMs: 6000
      })
    ]);

    const out = {
      up: null,
      down: null,
      flat: null,
      total: null,
      amount: null,
      limitUp: null,
      limitDown: null,
      leader: null
    };

    if (breadthResult.status === "fulfilled") {
      const breadth = breadthResult.value;
      if (breadth && breadth.total && (breadth.up || breadth.down)) {
        out.up = breadth.up;
        out.down = breadth.down;
        out.flat = breadth.flat;
        out.total = breadth.total;
      }
    }

    if (topResult.status === "fulfilled") {
      const leader = extremeRankItem(topResult.value.list, true);
      if (leader && marketId === "us") leader.code = leader.code.toUpperCase();
      out.leader = leader;
    }

    return out;
  }

  /** 东财涨停/跌停池的查询串（date 为北京时间 YYYYMMDD） */
  function buildPoolPath(apiPath, date, sort) {
    const q = buildQuery({
      ut: EAST_POOL_UT,
      dpt: "wz.ztzt",
      Pageindex: 0,
      pagesize: 1,
      sort,
      date
    });
    return apiPath + "?" + q + "&_=" + Date.now();
  }

  /** 当前北京时间 YYYYMMDD */
  function chinaDateYmd() {
    const now = new Date();
    const shifted = new Date(
      now.getTime() + (8 * 60 + now.getTimezoneOffset()) * 60000
    );
    const y = shifted.getFullYear();
    const m = String(shifted.getMonth() + 1).padStart(2, "0");
    const d = String(shifted.getDate()).padStart(2, "0");
    return `${y}${m}${d}`;
  }

  /**
   * 全市场涨停 / 跌停家数（仅 A 股，东财涨停/跌停池）
   * @returns {Promise<{limitUp:number,limitDown:number}>}
   */
  async function loadCnLimitUpDown() {
    const date = chinaDateYmd();
    const [zt, dt] = await Promise.allSettled([
      fetchEastMoneyJson(EAST_POOL_HOSTS, buildPoolPath("/getTopicZTPool", date, "fbt:asc")),
      fetchEastMoneyJson(EAST_POOL_HOSTS, buildPoolPath("/getTopicDTPool", date, "fund:asc"))
    ]);
    const limitUp =
      zt.status === "fulfilled" ? Number(zt.value?.data?.tc) || 0 : 0;
    const limitDown =
      dt.status === "fulfilled" ? Number(dt.value?.data?.tc) || 0 : 0;
    return { limitUp, limitDown };
  }

  /** 美股三大指数：道琼斯 / 纳斯达克 / 标普500 */
  async function loadUsIndices() {
    return loadIndicesByDefs(
      [
        { code: "DJIA", market: 100, name: "道琼斯" },
        { code: "NDX", market: 100, name: "纳斯达克" },
        { code: "SPX", market: 100, name: "标普500" }
      ],
      { upperCode: true }
    );
  }

  /** 美股全市场涨跌家数（纳斯达克 + 纽交所 + 美交所） */
  async function loadUsMarketBreadth() {
    return loadMarketBreadth("m:105,m:106,m:107");
  }

  /** 韩股主要指数：KOSPI / KOSPI200 */
  async function loadKrIndices() {
    return loadIndicesByDefs(
      [
        { code: "KS11", market: 100, name: "韩国KOSPI" },
        { code: "KOSPI200", market: 100, name: "韩国KOSPI200" }
      ],
      { upperCode: true }
    );
  }

  /** 韩股全市场涨跌家数 */
  async function loadKrMarketBreadth() {
    return loadMarketBreadth("m:177");
  }

  /** 日股主要指数：日经225 */
  async function loadJpIndices() {
    return loadIndicesByDefs(
      [{ code: "N225", market: 100, name: "日经225" }],
      { upperCode: true }
    );
  }

  /** 日股全市场涨跌家数 */
  async function loadJpMarketBreadth() {
    return loadMarketBreadth("m:176");
  }

  /** 港股主要指数：恒生 / 国企 / 恒生科技 */
  async function loadHkIndices() {
    return loadIndicesByDefs(
      [
        { code: "HSI", market: 100, name: "恒生指数" },
        { code: "HSCEI", market: 100, name: "恒生国企" },
        { code: "HSTECH", market: 124, name: "恒生科技" }
      ],
      { upperCode: true }
    );
  }

  /** 港股主板 + 创业板涨跌家数（排除涡轮等） */
  async function loadHkMarketBreadth() {
    return loadMarketBreadth("m:116+t:3,m:116+t:4");
  }

  /**
   * 美股行业板块
   * - boards：全市场 GICS，用于外层涨跌家数 / 涨跌幅
   * - stockBoards：东财「知名美股」分类，用于弹框成分股榜（GICS 的 b:USx 无成分列表）
   */
  const US_FAMOUS_SECTORS = [
    {
      code: "tech",
      name: "科技类",
      boards: ["US8"],
      stockBoards: ["MK0215"]
    },
    {
      code: "finance",
      name: "金融类",
      boards: ["US7"],
      stockBoards: ["MK0217"]
    },
    {
      code: "medfood",
      name: "医药食品类",
      boards: ["US6", "US5"],
      stockBoards: ["MK0218"]
    },
    {
      code: "media",
      name: "媒体类",
      boards: ["US9"],
      stockBoards: ["MK0220"]
    },
    {
      code: "autoene",
      name: "汽车能源类",
      boards: ["US1", "US4"],
      stockBoards: ["MK0219"]
    }
  ];

  function resolveUsFamousSector(codeOrName) {
    const raw = String(codeOrName || "").trim();
    if (!raw) return null;
    const upper = raw.toUpperCase();
    return (
      US_FAMOUS_SECTORS.find(
        (s) =>
          s.code === raw ||
          s.code.toUpperCase() === upper ||
          s.name === raw ||
          s.boards.some((b) => b.toUpperCase() === upper) ||
          (s.stockBoards || []).some((b) => b.toUpperCase() === upper)
      ) || null
    );
  }

  function usSectorFs(sector, { forStocks = false } = {}) {
    const codes = forStocks
      ? sector.stockBoards || sector.boards || [sector.code]
      : sector.boards || [sector.code];
    return codes.map((b) => "b:" + b).join(",");
  }

  /**
   * 美股行业列表（涨/跌家数 + 涨跌幅）
   * 用 m:202 板块指数自带 f104/f105/f3/f20；多子板块按市值加权涨跌幅
   * @returns {Promise<Array<{code,name,upCount,downCount,flatCount,change,mcap,total}>>}
   */
  async function loadUsFamousSectorStats() {
    const { list } = await fetchEastClist({
      fs: "m:202+t:2",
      fields: "f12,f14,f3,f20,f104,f105,f106",
      pn: 1,
      pz: 20,
      po: 1,
      fid: "f3"
    });
    const byCode = new Map();
    list.forEach((item) => {
      if (!item?.f12) return;
      const mcap = Number(item.f20);
      const changeRaw = item.f3;
      const change =
        changeRaw == null || changeRaw === "-"
          ? null
          : Number(changeRaw);
      byCode.set(String(item.f12).toUpperCase(), {
        upCount: Number(item.f104) || 0,
        downCount: Number(item.f105) || 0,
        flatCount: Number(item.f106) || 0,
        mcap: !Number.isNaN(mcap) && mcap > 0 ? mcap : 0,
        change: change == null || Number.isNaN(change) ? null : change
      });
    });

    return US_FAMOUS_SECTORS.map((sector) => {
      let upCount = 0;
      let downCount = 0;
      let flatCount = 0;
      let mcap = 0;
      let weighted = 0;
      let weight = 0;
      for (const board of sector.boards) {
        const row = byCode.get(String(board).toUpperCase());
        if (!row) continue;
        upCount += row.upCount;
        downCount += row.downCount;
        flatCount += row.flatCount;
        mcap += row.mcap;
        if (row.change != null && row.mcap > 0) {
          weighted += row.change * row.mcap;
          weight += row.mcap;
        } else if (row.change != null && weight === 0) {
          weighted += row.change;
          weight += 1;
        }
      }
      return {
        code: sector.code,
        name: sector.name,
        upCount,
        downCount,
        flatCount,
        change: weight > 0 ? round2(weighted / weight) : null,
        mcap,
        total: upCount + downCount + flatCount
      };
    });
  }

  /**
   * 美股行业成分股榜（知名美股分类池，弹框人气 / 涨跌幅）
   * - hot：按成交额（人气）
   * - gainers / losers：按涨跌幅
   *
   * @param {string} boardCodeOrName tech / 科技类 / MK0215
   * @param {"hot"|"gainers"|"losers"} [kind=hot]
   * @param {number} [limit=20]
   */
  async function loadUsSectorStocks(
    boardCodeOrName,
    kind = "hot",
    limit = 20
  ) {
    const sector = resolveUsFamousSector(boardCodeOrName);
    if (!sector) throw new Error("未知美股行业板块");
    const take = Math.max(1, Math.min(50, Number(limit) || 20));
    const rank =
      kind === "losers" ? "losers" : kind === "gainers" ? "gainers" : "hot";
    const fid = rank === "hot" ? "f6" : "f3";
    const po = rank === "losers" ? 0 : 1;

    const { list } = await fetchEastClist({
      fs: usSectorFs(sector, { forStocks: true }),
      fields: "f12,f13,f14,f2,f3,f6",
      pn: 1,
      pz: take,
      po,
      fid
    });

    return mapEastRankItems(list, take, {
      upperCode: true,
      zeroPriceNull: false,
      defaultMarket: 105
    }).map((item, i) =>
      rank === "hot" ? { ...item, hotRank: i + 1 } : item
    );
  }

  /**
   * 集合竞价/delay 占位时：用买一/卖一 vs 昨收补最新价和涨跌幅
   * f2/f3 为 "-" 时东财仍可能带 f18/f31/f32
   */
  function eastAuctionQuote(item) {
    const prev = eastNum(item?.f18);
    const bid = eastNum(item?.f31);
    const ask = eastNum(item?.f32);
    const price = bid || ask || null;
    if (price == null || prev == null || prev === 0) {
      return { price, change: null };
    }
    return { price, change: ((price - prev) / prev) * 100 };
  }

  /**
   * 映射东财涨跌榜行；f3 为 "-" / 无效时丢弃
   * （push2delay 对 A 股常返回 f2/f3="-"，海外市场正常）
   * @param {{ upperCode?: boolean, zeroPriceNull?: boolean, defaultMarket?: number|null, allowAuctionQuote?: boolean }} [opts]
   */
  function mapEastRankItems(list, take, opts = {}) {
    const {
      upperCode = false,
      zeroPriceNull = true,
      defaultMarket = null,
      allowAuctionQuote = false
    } = opts;
    return (list || [])
      .map((item) => {
        if (!item || item.f12 == null) return null;
        let change = eastNum(item.f3);
        let price = eastNum(item.f2);
        if (allowAuctionQuote && (change == null || price == null || price === 0)) {
          const auction = eastAuctionQuote(item);
          if (change == null) change = auction.change;
          if (price == null || price === 0) price = auction.price;
        }
        if (change == null) return null;
        let market = item.f13 != null ? Number(item.f13) : defaultMarket;
        // 东财港股列表常返回 f13=128，统一按港股 secid 前缀 116 处理
        if (market === 128) market = 116;
        let code = String(item.f12);
        if (upperCode) code = code.toUpperCase();
        return {
          code,
          name: String(item.f14 || item.f12),
          price:
            price == null || (zeroPriceNull && price === 0) ? null : price,
          change: round2(change),
          market: Number.isNaN(market) ? defaultMarket : market,
          /** 以下为详情字段，接口未返回时为 null（列表仍可展示为 --） */
          changeAmt: eastNum(item.f4),
          volume: eastNum(item.f5),
          amount: eastNum(item.f6),
          amplitude: eastNum(item.f7),
          turnoverRate: eastNum(item.f8),
          pe: eastNum(item.f9),
          volumeRatio: eastNum(item.f10),
          high: eastNum(item.f15),
          low: eastNum(item.f16),
          open: eastNum(item.f17),
          preClose: eastNum(item.f18),
          marketCap: eastNum(item.f20),
          floatCap: eastNum(item.f21),
          pb: eastNum(item.f23)
        };
      })
      .filter(Boolean)
      .slice(0, take);
  }

  /**
   * 通用东财涨跌榜（clist + fid=f3）
   * @param {string} fs
   * @param {"gainers"|"losers"} kind
   * @param {number} [limit]
   * @param {number} [page]
   * @param {Parameters<typeof mapEastRankItems>[2]} [mapOpts]
   * @param {{ hosts?: string[], timeoutMs?: number }} [fetchOpts]
   */
  let overseasRankEastBlockedUntil = 0;

  async function loadStockRankByFs(
    fs,
    kind = "gainers",
    limit = 10,
    page = 1,
    mapOpts = {},
    fetchOpts = {}
  ) {
    if (Date.now() < overseasRankEastBlockedUntil) {
      throw new Error("东财海外列表接口暂时不可用");
    }
    const take = Math.max(1, Math.min(100, Number(limit) || 10));
    const pn = Math.max(1, Number(page) || 1);
    try {
      const { list, total } = await fetchEastClist({
        fs,
        fields: "f12,f13,f14,f2,f3,f4,f5,f6,f7,f8,f9,f10,f15,f16,f17,f18,f20,f21,f23",
        pn,
        pz: take,
        po: kind === "losers" ? 0 : 1,
        ...fetchOpts
      });
      return {
        list: mapEastRankItems(list, take, mapOpts),
        total: Number(total) || 0
      };
    } catch (err) {
      // 东财海外列表连续失败时短暂停用，避免每次切页都等超时
      overseasRankEastBlockedUntil = Date.now() + 30000;
      throw err;
    }
  }

  /**
   * 新浪 A 股涨跌榜兜底（东财 delay 无 A 股涨跌幅时使用）
   * GET .../Market_Center.getHQNodeDataSimple  node=hs_a
   * 未开盘时 trade/changepercent 常为 0，改用买一/卖一 vs 昨收计算涨跌并本地排序
   */
  async function loadCnStockRankFromSina(kind = "gainers", limit = 10, page = 1) {
    const take = Math.max(1, Math.min(100, Number(limit) || 10));
    const pn = Math.max(1, Number(page) || 1);
    const isLosers = kind === "losers";
    const url =
      "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeDataSimple" +
      "?page=" +
      pn +
      "&num=" +
      take +
      "&sort=changepercent&asc=" +
      (isLosers ? "1" : "0") +
      "&node=hs_a&_=" +
      Date.now();

    const resp = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: abortTimeout(8000)
    });
    if (!resp.ok) throw new Error("新浪 A 股涨跌榜请求失败");
    const rows = await resp.json();
    if (!Array.isArray(rows)) throw new Error("新浪 A 股涨跌榜返回无效");

    const mapped = rows
      .map((item) => {
        if (!item || item.code == null) return null;
        const trade = Number(item.trade);
        const buy = Number(item.buy);
        const sell = Number(item.sell);
        const settle = Number(item.settlement);
        const hasLive = Number.isFinite(trade) && trade !== 0;
        const hasAuction =
          (Number.isFinite(buy) && buy !== 0) ||
          (Number.isFinite(sell) && sell !== 0);
        const price = hasLive
          ? trade
          : hasAuction
            ? buy || sell
            : Number.isFinite(settle) && settle !== 0
              ? settle
              : null;
        let change = Number(item.changepercent);
        if (
          (!Number.isFinite(change) || (change === 0 && !hasLive)) &&
          price != null &&
          Number.isFinite(settle) &&
          settle !== 0
        ) {
          change = ((price - settle) / settle) * 100;
        }
        if (!Number.isFinite(change)) return null;
        if (!hasLive && !hasAuction) return null;
        const code = normalizeCnCode(item.code);
        if (!code) return null;
        const ex = resolveCnExchange(code);
        const high = Number(item.high);
        const low = Number(item.low);
        const amplitude =
          Number.isFinite(high) &&
          Number.isFinite(low) &&
          Number.isFinite(settle) &&
          settle !== 0
            ? ((high - low) / settle) * 100
            : null;
        return {
          code,
          name: String(item.name || code),
          price,
          change: round2(change),
          market: ex === "sh" ? 1 : 0,
          changeAmt: Number.isFinite(Number(item.pricechange))
            ? round2(item.pricechange)
            : null,
          open: Number.isFinite(Number(item.open)) ? Number(item.open) : null,
          high: Number.isFinite(high) ? high : null,
          low: Number.isFinite(low) ? low : null,
          preClose:
            Number.isFinite(settle) && settle !== 0 ? settle : null,
          volume: Number.isFinite(Number(item.volume))
            ? Number(item.volume)
            : null,
          amount: Number.isFinite(Number(item.amount))
            ? Number(item.amount)
            : null,
          amplitude: amplitude == null ? null : round2(amplitude)
        };
      })
      .filter(Boolean)
      .sort((a, b) => (isLosers ? a.change - b.change : b.change - a.change));

    let total = mapped.length;
    try {
      const countResp = await fetch(
        "https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeStockCount?node=hs_a&_=" +
          Date.now(),
        { headers: { Accept: "application/json" }, signal: abortTimeout(5000) }
      );
      if (countResp.ok) {
        total = Number(await countResp.json()) || total;
      }
    } catch {
      /* ignore */
    }

    return {
      list: mapped,
      total: total || mapped.length
    };
  }

  /**
   * A 股涨幅榜 / 跌幅榜（沪深京 A 股，服务端分页，不限条数）
   * 优先东财 clist；push2 不可达或 delay 无有效涨跌幅时回退新浪
   *
   * @param {"gainers"|"losers"} kind
   * @param {number} [limit=10]
   * @param {number} [page=1]
   * @returns {Promise<{ list: Array<{ code, name, price, change, market }>, total: number }>}
   */
  async function loadCnStockRank(kind = "gainers", limit = 10, page = 1) {
    const take = Math.max(1, Math.min(100, Number(limit) || 10));
    const pn = Math.max(1, Number(page) || 1);
    const isLosers = kind === "losers";

    try {
      const { list, total } = await fetchEastClist({
        fs: "m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048",
        fields: "f12,f13,f14,f2,f3,f4,f5,f6,f7,f8,f9,f10,f15,f16,f17,f18,f20,f21,f23",
        pn,
        pz: take,
        po: isLosers ? 0 : 1,
        timeoutMs: 3500
      });
      const mapped = mapEastRankItems(list, take, {
        allowAuctionQuote: true
      }).sort((a, b) => (isLosers ? a.change - b.change : b.change - a.change));
      if (mapped.length) {
        return { list: mapped, total: Number(total) || mapped.length };
      }
    } catch {
      /* 东财失败或 delay 无有效涨跌幅 → 新浪 */
    }

    return loadCnStockRankFromSina(kind, take, pn);
  }

  /** 东财列表不可用时，用主要权重股 + 腾讯行情兜底（本地排序） */
  const US_RANK_FALLBACK_CODES = [
    "AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AVGO",
    "JPM", "LLY", "V", "UNH", "XOM", "MA", "COST", "JNJ", "HD", "PG",
    "NFLX", "AMD"
  ];
  const HK_RANK_FALLBACK_CODES = [
    "00700", "09988", "03690", "01810", "00939", "01398", "00883", "01299",
    "00005", "00388", "02318", "00941", "09618", "01024", "02020", "09999",
    "01109", "00688", "02269", "00027"
  ];
  const JP_RANK_FALLBACK_CODES = [
    "7203", "6758", "9984", "8306", "6861", "9432", "8035", "6098",
    "4063", "4568", "6902", "7267", "6501", "8058", "8001", "9433",
    "8766", "6367", "4519", "6594"
  ];
  const KR_RANK_FALLBACK_CODES = [
    "005930", "000660", "373220", "207940", "005380", "000270", "068270",
    "035420", "035720", "051910", "006400", "005490", "012330", "028260",
    "105560", "055550", "086790", "015760", "033780", "017670"
  ];

  /**
   * 美股涨幅榜 / 跌幅榜（纳斯达克 + 纽交所 + 美交所，分页）
   * 优先东财 clist（对齐 go-stock-dev getDCStockInfo）；失败时用腾讯主要美股兜底
   */
  async function loadUsStockRank(kind = "gainers", limit = 10, page = 1) {
    try {
      const result = await loadStockRankByFs(
        "m:105,m:106,m:107",
        kind,
        limit,
        page,
        { upperCode: true, zeroPriceNull: false, defaultMarket: 105 },
        { hosts: [EAST_PUSH_HOSTS[0]], timeoutMs: 3500 }
      );
      if (result.list.length) return result;
    } catch {
      /* 东财美股列表不可用时走腾讯兜底 */
    }
    return loadTencentCuratedRank(US_RANK_FALLBACK_CODES, kind, limit, page, "us");
  }

  /** 韩股涨幅榜 / 跌幅榜（优先东财 market=177；失败时用腾讯主要韩股兜底） */
  async function loadKrStockRank(kind = "gainers", limit = 10, page = 1) {
    try {
      const result = await loadStockRankByFs(
        "m:177",
        kind,
        limit,
        page,
        { defaultMarket: 177 },
        { hosts: [EAST_PUSH_HOSTS[0]], timeoutMs: 3500 }
      );
      if (result.list.length) return result;
    } catch {
      /* 东财韩股列表不可用时走腾讯兜底 */
    }
    return loadTencentCuratedRank(KR_RANK_FALLBACK_CODES, kind, limit, page, "kr");
  }

  /** 日股涨幅榜 / 跌幅榜（优先东财 market=176；失败时用腾讯主要日股兜底） */
  async function loadJpStockRank(kind = "gainers", limit = 10, page = 1) {
    try {
      const result = await loadStockRankByFs(
        "m:176",
        kind,
        limit,
        page,
        { defaultMarket: 176 },
        { hosts: [EAST_PUSH_HOSTS[0]], timeoutMs: 3500 }
      );
      if (result.list.length) return result;
    } catch {
      /* 东财日股列表不可用时走腾讯兜底 */
    }
    return loadTencentCuratedRank(JP_RANK_FALLBACK_CODES, kind, limit, page, "jp");
  }

  /**
   * 港股涨幅榜 / 跌幅榜（优先东财 m:116；失败时用腾讯全量港股排行）
   */
  async function loadHkStockRank(kind = "gainers", limit = 10, page = 1) {
    try {
      const result = await loadStockRankByFs(
        "m:116",
        kind,
        limit,
        page,
        { defaultMarket: 116 },
        { hosts: [EAST_PUSH_HOSTS[0]], timeoutMs: 3500 }
      );
      if (result.list.length) return result;
    } catch {
      /* 东财港股列表不可用时走腾讯兜底 */
    }
    try {
      const result = await loadHkStockRankFromTencent(kind, limit, page);
      if (result.list.length) return result;
    } catch {
      /* 腾讯港股排行不可用时再用主要港股兜底 */
    }
    return loadTencentCuratedRank(HK_RANK_FALLBACK_CODES, kind, limit, page, "hk");
  }

  /**
   * 贵金属实时行情（对齐东财黄金页）
   * kind:
   *   spotIntl    国际现货 / 货币贵金属（m:122 黄金、白银兑各货币）
   *   futuresIntl 国际贵金属期货（COMEX 黄金/白银等）
   *   sge         上海黄金交易所现货
   *   shfe        上期所沪金 / 沪银
   */
  const METAL_QUOTE_FIELDS =
    "f2,f3,f4,f5,f6,f12,f13,f14,f15,f16,f17,f18,f31,f32,f34";

  const METAL_KIND_META = {
    spotIntl: {
      label: "国际现货",
      sub: "伦敦金/银及货币贵金属 · 盎司计价",
      fs: "m:122",
      pz: 50
    },
    futuresIntl: {
      label: "国际期货",
      sub: "COMEX 黄金/白银 · 美元/盎司",
      fs: "m:101",
      pz: 120
    },
    sge: {
      label: "上金所",
      sub: "上海黄金交易所现货 · 金元/克 · 银元/千克",
      fs: "m:118",
      pz: 40
    },
    shfe: {
      label: "沪金沪银",
      sub: "上期所黄金/白银期货 · 金元/克 · 银元/千克",
      fs: "m:113",
      pz: 300
    }
  };

  function mapMetalQuoteRow(item) {
    const code = String(item?.f12 || "").trim();
    if (!code) return null;
    return {
      code,
      name: String(item.f14 || code),
      market: item.f13 != null ? Number(item.f13) : null,
      price: eastNum(item.f2),
      change: eastNum(item.f3),
      changeAmt: eastNum(item.f4),
      high: eastNum(item.f15),
      low: eastNum(item.f16),
      open: eastNum(item.f17),
      preClose: eastNum(item.f18),
      volume: eastNum(item.f5),
      amount: eastNum(item.f6),
      bid: eastNum(item.f31),
      ask: eastNum(item.f32),
      openInterest: eastNum(item.f34)
    };
  }

  function isIntlMetalFuture(row) {
    return /^(GC|SI|QO|QI|MGC|PL|PA)/i.test(row.code || "");
  }

  function isShfePreciousMetal(row) {
    return /^(au|ag)/i.test(row.code || "");
  }

  function isSgePreciousMetal(row) {
    return /金|银|铂|钯/.test(row.name || "");
  }

  function metalVolumeOf(row) {
    return row.volume > 0 ? row.volume : 0;
  }

  function sortMetalRows(kind, list) {
    const rows = list.slice();
    if (kind === "spotIntl") {
      rows.sort((a, b) => {
        const rank = (row) => {
          const c = String(row.code || "").toUpperCase();
          if (c === "XAU") return 0;
          if (c === "XAG") return 1;
          if (c.endsWith("XAU")) return 2;
          if (c.endsWith("XAG")) return 3;
          return 4;
        };
        const d = rank(a) - rank(b);
        if (d) return d;
        return (b.change || 0) - (a.change || 0);
      });
      return rows;
    }
    if (kind === "futuresIntl") {
      rows.sort((a, b) => {
        const cont = (row) => (/00Y$/i.test(row.code) ? 0 : 1);
        const d = cont(a) - cont(b);
        if (d) return d;
        return metalVolumeOf(b) - metalVolumeOf(a);
      });
      return rows;
    }
    if (kind === "shfe") {
      rows.sort((a, b) => {
        const rank = (row) => {
          const c = String(row.code || "").toLowerCase();
          if (c === "aum" || c === "agm") return 0;
          if (c === "aus" || c === "ags") return 1;
          return 2;
        };
        const d = rank(a) - rank(b);
        if (d) return d;
        return metalVolumeOf(b) - metalVolumeOf(a);
      });
      return rows;
    }
    rows.sort((a, b) => {
      const live = (row) => (row.price != null ? 0 : 1);
      const d = live(a) - live(b);
      if (d) return d;
      return metalVolumeOf(b) - metalVolumeOf(a);
    });
    return rows;
  }

  function filterMetalRows(kind, list) {
    if (kind === "futuresIntl") {
      return list.filter(
        (row) => isIntlMetalFuture(row) && (row.price != null || /00Y$/i.test(row.code))
      );
    }
    if (kind === "shfe") {
      return list.filter(
        (row) => isShfePreciousMetal(row) && row.price != null
      );
    }
    if (kind === "sge") {
      return list.filter(isSgePreciousMetal);
    }
    return list.filter((row) => row.price != null || row.change != null);
  }

  const METAL_FALLBACK_SECIDS = {
    spotIntl: "122.XAU,122.XAG",
    futuresIntl: "101.GC00Y,101.SI00Y,101.QO00Y,101.QI00Y,101.MGC00Y",
    shfe: "113.aum,113.agm,113.aus,113.ags",
    sge: "118.AUTD,118.AGTD,118.AU9999,118.SHAU,118.SHAG"
  };

  async function loadMetalsQuotesFallback(kind) {
    const secids = METAL_FALLBACK_SECIDS[kind];
    if (!secids) return [];
    const json = await fetchEastUlist(secids, METAL_QUOTE_FIELDS);
    return sortMetalRows(
      kind,
      normalizeEastDiff(json).map(mapMetalQuoteRow).filter(Boolean)
    );
  }

  const metalQuotesCache = {};
  const METAL_CACHE_TTL_MS = 10 * 60 * 1000;

  async function loadMetalsQuotes(kind = "spotIntl") {
    const next = METAL_KIND_META[kind] ? kind : "spotIntl";
    const meta = METAL_KIND_META[next];
    let list = [];
    let total = 0;
    try {
      const result = await fetchEastClist({
        fs: meta.fs,
        fields: METAL_QUOTE_FIELDS,
        pn: 1,
        pz: meta.pz,
        po: 1,
        fid: "f3"
      });
      list = result.list || [];
      total = result.total || 0;
    } catch (_) {
      /* 东财不通 → 下面兜底 */
    }
    const mapped = (list || []).map(mapMetalQuoteRow).filter(Boolean);
    let rows = sortMetalRows(next, filterMetalRows(next, mapped));
    if (!rows.length) {
      try {
        rows = await loadMetalsQuotesFallback(next);
      } catch (_) {
        rows = [];
      }
    }
    if (!rows.length) {
      const cached = metalQuotesCache[next];
      if (cached && Date.now() - cached.at < METAL_CACHE_TTL_MS) {
        return cached.data;
      }
    }
    const result = {
      kind: next,
      label: meta.label,
      sub: meta.sub,
      list: rows,
      total: total || rows.length
    };
    if (rows.length) metalQuotesCache[next] = { at: Date.now(), data: result };
    return result;
  }

  /**
   * 原油实时行情（对齐东财期货 / 能源页）
   * kind:
   *   intl  国际原油（NYMEX WTI / ICE 布伦特 / 迷你原油）
   *   ine   上期能源原油（上海国际能源交易中心 SC）
   */
  const OIL_QUOTE_FIELDS = METAL_QUOTE_FIELDS;

  const OIL_KIND_META = {
    intl: {
      label: "国际原油",
      sub: "NYMEX WTI / ICE 布伦特 · 美元/桶",
      sources: [
        { fs: "m:102", pz: 120, test: /^(CL|QM)/i },
        { fs: "m:112", pz: 80, test: /^B/i }
      ]
    },
    ine: {
      label: "上期能源",
      sub: "上海国际能源交易中心原油 · 元/桶",
      sources: [{ fs: "m:142", pz: 80, test: /^sc/i }]
    }
  };

  const OIL_FALLBACK_SECIDS = {
    intl: "102.CL00Y,112.B00Y,102.QM00Y",
    ine: "142.scm,142.scs"
  };

  function mapOilQuoteRow(item) {
    return mapMetalQuoteRow(item);
  }

  function oilVolumeOf(row) {
    return row.volume > 0 ? row.volume : 0;
  }

  function isOilContinuous(row) {
    const c = String(row.code || "").toLowerCase();
    return /00y$/i.test(c) || c === "scm" || c === "scs";
  }

  function oilRank(row) {
    const c = String(row.code || "").toUpperCase();
    if (c === "CL00Y") return 0;
    if (c === "B00Y") return 1;
    if (c === "QM00Y") return 2;
    if (c === "SCM") return 0;
    if (c === "SCS") return 1;
    if (/^CL/i.test(c)) return 10;
    if (/^B/i.test(c)) return 11;
    if (/^QM/i.test(c)) return 12;
    if (/^SC/i.test(c)) return 10;
    return 20;
  }

  function sortOilRows(kind, list) {
    const rows = list.slice();
    rows.sort((a, b) => {
      const cont = (isOilContinuous(a) ? 0 : 1) - (isOilContinuous(b) ? 0 : 1);
      if (cont) return cont;
      const d = oilRank(a) - oilRank(b);
      if (d) return d;
      const live = (a.price != null ? 0 : 1) - (b.price != null ? 0 : 1);
      if (live) return live;
      return oilVolumeOf(b) - oilVolumeOf(a);
    });
    return rows;
  }

  function filterOilRows(kind, list, test) {
    return list.filter((row) => {
      if (!test.test(row.code || "")) return false;
      if (isOilContinuous(row)) return true;
      return row.price != null || row.change != null;
    });
  }

  async function loadOilQuotesFallback(kind) {
    const secids = OIL_FALLBACK_SECIDS[kind];
    if (!secids) return [];
    const json = await fetchEastUlist(secids, OIL_QUOTE_FIELDS);
    return sortOilRows(
      kind,
      normalizeEastDiff(json).map(mapOilQuoteRow).filter(Boolean)
    );
  }

  async function loadOilQuotes(kind = "intl") {
    const next = OIL_KIND_META[kind] ? kind : "intl";
    const meta = OIL_KIND_META[next];
    const chunks = await Promise.all(
      meta.sources.map(async (src) => {
        try {
          const { list } = await fetchEastClist({
            fs: src.fs,
            fields: OIL_QUOTE_FIELDS,
            pn: 1,
            pz: src.pz,
            po: 1,
            fid: "f3"
          });
          const mapped = (list || []).map(mapOilQuoteRow).filter(Boolean);
          return filterOilRows(next, mapped, src.test);
        } catch (_) {
          return [];
        }
      })
    );
    let rows = sortOilRows(next, chunks.flat());
    if (!rows.length) {
      try {
        rows = await loadOilQuotesFallback(next);
      } catch (_) {
        rows = [];
      }
    }
    return {
      kind: next,
      label: meta.label,
      sub: meta.sub,
      list: rows,
      total: rows.length
    };
  }

  /**
   * 美联储 / 美元利率（纽约联储官方 + 东财美债收益率）
   * kind:
   *   overview  利率概览（目标区间、EFFR、SOFR 等）
   *   treasury  美债收益率（2Y/5Y/10Y/30Y）
   *   history   有效联邦基金利率近端历史
   */
  const NYFED_RATES_HOST = "https://markets.newyorkfed.org";

  const FED_KIND_META = {
    overview: {
      label: "利率概览",
      sub: "纽约联储 · 联邦基金目标区间 / EFFR / SOFR"
    },
    treasury: {
      label: "美债收益率",
      sub: "美国国债收益率 · 2年 / 5年 / 10年 / 30年"
    },
    history: {
      label: "EFFR 历史",
      sub: "有效联邦基金利率 · 近 30 个交易日"
    }
  };

  const FED_RATE_META = {
    TARGET: {
      name: "联邦基金目标利率",
      code: "FFTR",
      tip: "FOMC 目标区间"
    },
    EFFR: {
      name: "有效联邦基金利率",
      code: "EFFR",
      tip: "隔夜银行间拆借有效利率"
    },
    SOFR: {
      name: "担保隔夜融资利率",
      code: "SOFR",
      tip: "美元无风险利率基准"
    },
    OBFR: {
      name: "隔夜银行融资利率",
      code: "OBFR",
      tip: "Overnight Bank Funding Rate"
    },
    TGCR: {
      name: "三方一般抵押利率",
      code: "TGCR",
      tip: "Tri-Party General Collateral Rate"
    },
    BGCR: {
      name: "广义一般抵押利率",
      code: "BGCR",
      tip: "Broad General Collateral Rate"
    }
  };

  const US_TREASURY_FIELDS = [
    { key: "EMG00001306", tenor: "2Y", name: "美债 2 年期" },
    { key: "EMG00001308", tenor: "5Y", name: "美债 5 年期" },
    { key: "EMG00001310", tenor: "10Y", name: "美债 10 年期" },
    { key: "EMG00001312", tenor: "30Y", name: "美债 30 年期" }
  ];

  async function fetchNyFedJson(pathWithQuery) {
    const url = NYFED_RATES_HOST + pathWithQuery;
    const resp = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: abortTimeout(10000)
    });
    if (!resp.ok) throw new Error("纽约联储利率请求失败");
    return resp.json();
  }

  function nyFedNum(v) {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function findNyFedRate(list, type) {
    return (list || []).find((r) => String(r?.type || "").toUpperCase() === type) || null;
  }

  function formatFedTargetRange(from, to) {
    if (from == null && to == null) return null;
    if (from != null && to != null) {
      return Number(from).toFixed(2) + "–" + Number(to).toFixed(2);
    }
    const v = from != null ? from : to;
    return Number(v).toFixed(2);
  }

  async function loadFedOverview() {
    const json = await fetchNyFedJson("/api/rates/all/latest.json");
    const rates = json?.refRates || [];
    const effr = findNyFedRate(rates, "EFFR");
    const sofr = findNyFedRate(rates, "SOFR");
    const obfr = findNyFedRate(rates, "OBFR");
    const tgcr = findNyFedRate(rates, "TGCR");
    const bgcr = findNyFedRate(rates, "BGCR");

    const targetFrom = nyFedNum(effr?.targetRateFrom);
    const targetTo = nyFedNum(effr?.targetRateTo);
    const asOf = String(effr?.effectiveDate || sofr?.effectiveDate || "").slice(0, 10);

    let treasurySnap = null;
    try {
      const ty = await loadFedTreasuryYields(5);
      treasurySnap = ty.list?.[0] || null;
    } catch (_) {
      treasurySnap = null;
    }

    const list = [];
    list.push({
      id: "target",
      kind: "target",
      name: FED_RATE_META.TARGET.name,
      code: FED_RATE_META.TARGET.code,
      tip: FED_RATE_META.TARGET.tip,
      valueText: formatFedTargetRange(targetFrom, targetTo),
      value: targetTo != null ? targetTo : targetFrom,
      targetFrom,
      targetTo,
      unit: "%",
      date: asOf,
      volume: null,
      highlight: true
    });

    function pushRate(row, metaKey) {
      if (!row) return;
      const meta = FED_RATE_META[metaKey];
      const value = nyFedNum(row.percentRate);
      if (value == null && !row.percentRate && row.percentRate !== 0) return;
      list.push({
        id: meta.code.toLowerCase(),
        kind: "rate",
        name: meta.name,
        code: meta.code,
        tip: meta.tip,
        value,
        valueText: value == null ? null : value.toFixed(2),
        unit: "%",
        date: String(row.effectiveDate || "").slice(0, 10),
        volume: nyFedNum(row.volumeInBillions),
        p1: nyFedNum(row.percentPercentile1),
        p25: nyFedNum(row.percentPercentile25),
        p75: nyFedNum(row.percentPercentile75),
        p99: nyFedNum(row.percentPercentile99),
        targetFrom: nyFedNum(row.targetRateFrom),
        targetTo: nyFedNum(row.targetRateTo),
        highlight: metaKey === "EFFR" || metaKey === "SOFR"
      });
    }

    pushRate(effr, "EFFR");
    pushRate(sofr, "SOFR");
    pushRate(obfr, "OBFR");
    pushRate(tgcr, "TGCR");
    pushRate(bgcr, "BGCR");

    if (treasurySnap) {
      US_TREASURY_FIELDS.forEach((f) => {
        const v = treasurySnap[f.tenor];
        if (v == null) return;
        list.push({
          id: "ust-" + f.tenor.toLowerCase(),
          kind: "treasury",
          name: f.name,
          code: "UST" + f.tenor,
          tip: "美国国债名义收益率",
          value: v,
          valueText: Number(v).toFixed(2),
          unit: "%",
          date: treasurySnap.date,
          volume: null
        });
      });
    }

    return {
      kind: "overview",
      label: FED_KIND_META.overview.label,
      sub: FED_KIND_META.overview.sub,
      asOf,
      targetFrom,
      targetTo,
      list,
      total: list.length
    };
  }

  async function loadFedTreasuryYields(pageSize = 40) {
    const json = await fetchDatacenterJson(
      buildDatacenterUrl(EAST_DC_WEB, {
        reportName: "RPTA_WEB_TREASURYYIELD",
        columns: "ALL",
        pageNumber: "1",
        pageSize: String(pageSize),
        sortColumns: "SOLAR_DATE",
        sortTypes: "-1",
        source: "WEB",
        client: "WEB"
      })
    );
    const rows = (json?.result?.data || [])
      .map((row) => {
        const date = normalizeReportDate(row.SOLAR_DATE);
        const item = { date, kind: "treasury-row" };
        let any = false;
        US_TREASURY_FIELDS.forEach((f) => {
          const v = numOrNull(row[f.key]);
          item[f.tenor] = v;
          if (v != null) any = true;
        }); 
        if (!any) return null;
        if (item["2Y"] != null && item["10Y"] != null) {
          item.spread2s10s = round2(item["10Y"] - item["2Y"]);
        } else {
          item.spread2s10s = null;
        }
        return item;
      })
      .filter(Boolean);

    return {
      kind: "treasury",
      label: FED_KIND_META.treasury.label,
      sub: FED_KIND_META.treasury.sub,
      list: rows,
      total: rows.length
    };
  }

  async function loadFedEffrHistory() {
    const json = await fetchNyFedJson("/api/rates/unsecured/effr/last/30.json");
    const list = (json?.refRates || []).map((row) => {
      const value = nyFedNum(row.percentRate);
      const targetFrom = nyFedNum(row.targetRateFrom);
      const targetTo = nyFedNum(row.targetRateTo);
      return {
        id: "effr-" + String(row.effectiveDate || ""),
        kind: "history",
        name: "有效联邦基金利率",
        code: "EFFR",
        date: String(row.effectiveDate || "").slice(0, 10),
        value,
        valueText: value == null ? null : value.toFixed(2),
        unit: "%",
        targetFrom,
        targetTo,
        targetText: formatFedTargetRange(targetFrom, targetTo),
        volume: nyFedNum(row.volumeInBillions),
        p1: nyFedNum(row.percentPercentile1),
        p99: nyFedNum(row.percentPercentile99)
      };
    });
    return {
      kind: "history",
      label: FED_KIND_META.history.label,
      sub: FED_KIND_META.history.sub,
      list,
      total: list.length
    };
  }

  async function loadFedRates(kind = "overview") {
    const next = FED_KIND_META[kind] ? kind : "overview";
    if (next === "treasury") return loadFedTreasuryYields(40);
    if (next === "history") return loadFedEffrHistory();
    return loadFedOverview();
  }

  /**
   * 债券 / 固定收益（对齐东财债券行情中心）
   * kind:
   *   treasury    国债（含国开/进出/农发等利率债）
   *   local       地方债
   *   credit      企业债 / 公司债
   *   convertible 可转债
   */
  const BOND_QUOTE_FIELDS =
    "f2,f3,f4,f5,f6,f8,f12,f13,f14,f15,f16,f17,f18,f227,f228,f229,f230,f232,f233,f234,f235,f236,f237,f238,f239,f240,f241,f242,f243";

  const BOND_KIND_META = {
    treasury: {
      label: "国债",
      sub: "国债及政策性金融债 · 利率债",
      fs: ["m:1+b:MK0351,m:0+b:MK0351"],
      pz: 80
    },
    local: {
      label: "地方债",
      sub: "地方政府债 · 相对稳健的固收品种",
      fs: [
        "m:1+b:MK0404,m:0+b:MK0404",
        "m:1+b:MK0406,m:0+b:MK0406",
        "m:1+t:8,m:0+t:8"
      ],
      pz: 80
    },
    credit: {
      label: "企业债",
      sub: "公司债 / 企业债 · 按成交额排序",
      fs: ["m:1+b:MK0352,m:0+b:MK0352", "m:1+b:MK0353,m:0+b:MK0353"],
      pz: 80
    },
    convertible: {
      label: "可转债",
      sub: "沪深可转债 · 含转股溢价与正股",
      fs: ["b:MK0354"],
      pz: 60
    }
  };

  function formatEastYmd(v) {
    const s = String(v || "").replace(/\D/g, "");
    if (s.length !== 8) return null;
    return s.slice(0, 4) + "-" + s.slice(4, 6) + "-" + s.slice(6, 8);
  }

  function mapBondQuoteRow(item, kind) {
    const code = String(item?.f12 || "").trim();
    if (!code) return null;
    const name = String(item.f14 || code);
    const row = {
      code,
      name,
      kind,
      market: item.f13 != null ? Number(item.f13) : null,
      price: eastNum(item.f2),
      change: eastNum(item.f3),
      changeAmt: eastNum(item.f4),
      volume: eastNum(item.f5),
      amount: eastNum(item.f6),
      turnover: eastNum(item.f8),
      high: eastNum(item.f15),
      low: eastNum(item.f16),
      open: eastNum(item.f17),
      preClose: eastNum(item.f18)
    };
    if (kind === "convertible") {
      row.bondValue = eastNum(item.f227);
      row.stockPrice = eastNum(item.f229);
      row.stockChange = eastNum(item.f230);
      row.stockCode = String(item.f232 || "").trim() || null;
      row.stockMarket = item.f233 != null ? Number(item.f233) : null;
      row.stockName = String(item.f234 || "").trim() || null;
      row.convertPrice = eastNum(item.f235);
      row.convertValue = eastNum(item.f236);
      row.premium = eastNum(item.f237);
      row.bondPremium = eastNum(item.f238);
      row.putTrigger = eastNum(item.f239);
      row.remainSize = eastNum(item.f240);
      row.redeemPrice = eastNum(item.f241);
      row.convertStart = formatEastYmd(item.f242);
      row.listDate = formatEastYmd(item.f243);
    }
    return row;
  }

  function isBondRepoName(name) {
    return /回购|逆回购|^GC|R-\d|深-\d|沪-\d/.test(String(name || ""));
  }

  function isPlausibleBondQuote(row, kind) {
    if (!row || row.price == null) return false;
    if (isBondRepoName(row.name)) return false;
    if (kind === "convertible") {
      return row.price > 0 && row.price < 400;
    }
    if (row.price < 50 || row.price > 160) return false;
    if (row.change != null && Math.abs(row.change) > 12) return false;
    if (kind === "local") {
      const n = String(row.name || "");
      if (/转债|可转|可交/.test(n)) return false;
      return (
        /地方债|政府债|专项债|一般债/.test(n) ||
        /^\d{2}[\u4e00-\u9fa5]{2,8}\d{2,3}$/.test(n) ||
        /^(13|18|19|20)\d{4}$/.test(row.code)
      );
    }
    return true;
  }

  function sortBondRows(list) {
    return list.slice().sort((a, b) => {
      const live = (row) => (row.price != null ? 0 : 1);
      const d = live(a) - live(b);
      if (d) return d;
      return (b.amount || 0) - (a.amount || 0);
    });
  }

  async function fetchBondClistRows(fs, pz) {
    const { list, total } = await fetchEastClist({
      fs,
      fields: BOND_QUOTE_FIELDS,
      pn: 1,
      pz,
      po: 1,
      fid: "f6"
    });
    return { list: list || [], total: total || 0 };
  }

  /** 东财可转债列表（datacenter，含代码/正股，无实时价） */
  let cbListCache = { at: 0, rows: null };
  const CB_LIST_TTL_MS = 24 * 3600 * 1000;

  async function fetchConvertibleBondList() {
    if (cbListCache.rows && Date.now() - cbListCache.at < CB_LIST_TTL_MS) {
      return cbListCache.rows;
    }
    const url =
      "https://datacenter-web.eastmoney.com/api/data/v1/get?reportName=RPT_BOND_CB_LIST&columns=SECURITY_CODE,SECUCODE,SECURITY_NAME_ABBR,CONVERT_STOCK_CODE,CORRECODE_NAME_ABBR&pageNumber=1&pageSize=1000&source=WEB&client=WEB&_=" +
      Date.now();
    const resp = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: abortTimeout(10000)
    });
    if (!resp.ok) throw new Error("可转债列表请求失败");
    const json = await resp.json();
    const rows = (json?.result?.data || [])
      .map((row) => {
        const code = String(row.SECURITY_CODE || "").trim();
        const suffix = String(row.SECUCODE || "").split(".")[1] || "";
        const prefix = suffix === "SH" ? "sh" : suffix === "SZ" ? "sz" : "";
        if (!code || !prefix) return null;
        return {
          code,
          symbol: prefix + code,
          name: String(row.SECURITY_NAME_ABBR || code),
          stockCode: String(row.CONVERT_STOCK_CODE || "").trim(),
          stockName: String(row.CORRECODE_NAME_ABBR || "").trim()
        };
      })
      .filter(Boolean);
    cbListCache = { at: Date.now(), rows };
    return rows;
  }

  /** 可转债回退：datacenter 代码列表 + 腾讯快照（东财 clist 不通时） */
  async function loadConvertibleBondsFromTencent() {
    const list = await fetchConvertibleBondList();
    if (!list.length) return [];
    const rows = [];
    const batchSize = 80;
    for (let i = 0; i < list.length; i += batchSize) {
      const batch = list.slice(i, i + batchSize);
      const text = await fetchTencentQuoteText(batch.map((r) => r.symbol));
      const parsed = parseTencentSnapshotRows(text);
      const byCode = new Map();
      parsed.forEach((row) => {
        byCode.set(row.rawCode.replace(/^\./, "").split(".")[0], row);
      });
      batch.forEach((item) => {
        const q = byCode.get(item.code);
        if (!q || q.price == null || q.price === 0) return;
        rows.push({
          code: item.code,
          name: item.name,
          kind: "convertible",
          market: item.symbol.startsWith("sh") ? 1 : 0,
          price: q.price,
          change: q.change,
          changeAmt: q.changeAmt,
          volume: q.volume,
          amount: q.amountWan != null ? q.amountWan * 1e4 : null,
          turnover: q.turnoverRate,
          high: q.high,
          low: q.low,
          open: q.open,
          preClose: q.prev,
          stockCode: item.stockCode || null,
          stockName: item.stockName || null,
          stockPrice: null,
          stockChange: null
        });
      });
    }
    return rows.sort((a, b) => (b.amount || 0) - (a.amount || 0)).slice(0, 50);
  }

  const bondQuotesCache = {};
  const BOND_CACHE_TTL_MS = 10 * 60 * 1000;

  async function loadBondsQuotes(kind = "treasury") {
    const next = BOND_KIND_META[kind] ? kind : "treasury";
    const meta = BOND_KIND_META[next];
    let mapped = [];
    let total = 0;
    let lastError = null;
    const fsList = Array.isArray(meta.fs) ? meta.fs : [meta.fs];

    for (let i = 0; i < fsList.length; i++) {
      try {
        const result = await fetchBondClistRows(fsList[i], meta.pz);
        const rows = result.list
          .map((item) => mapBondQuoteRow(item, next))
          .filter((row) => isPlausibleBondQuote(row, next));
        if (rows.length) {
          mapped = rows;
          total = result.total;
          break;
        }
      } catch (err) {
        lastError = err;
      }
    }

    if (!mapped.length && next === "convertible") {
      try {
        const fallback = await loadConvertibleBondsFromTencent();
        if (fallback.length) {
          const result = {
            kind: next,
            label: meta.label,
            sub: meta.sub,
            list: fallback,
            total: fallback.length
          };
          bondQuotesCache[next] = { at: Date.now(), data: result };
          return result;
        }
      } catch (_) {
        /* 回退失败则尝试缓存/空列表 */
      }
    }

    if (!mapped.length) {
      const cached = bondQuotesCache[next];
      if (cached && Date.now() - cached.at < BOND_CACHE_TTL_MS) {
        return cached.data;
      }
    }

    const rows = sortBondRows(mapped).slice(0, next === "convertible" ? 50 : 40);
    const result = {
      kind: next,
      label: meta.label,
      sub: meta.sub,
      list: rows,
      total: total || rows.length
    };
    if (rows.length) bondQuotesCache[next] = { at: Date.now(), data: result };
    return result;
  }

  /**
   * 主流虚拟币（币安 USDT 现货）
   * circulating / maxSupply 为近似流通量，用于估算市值
   */
  const CRYPTO_COINS = [
    {
      code: "BTC",
      symbol: "BTCUSDT",
      name: "比特币",
      nameEn: "Bitcoin",
      circulating: 19.92e6,
      maxSupply: 21e6,
      desc: "市值第一的加密资产，工作量证明，常被视为数字黄金"
    },
    {
      code: "ETH",
      symbol: "ETHUSDT",
      name: "以太坊",
      nameEn: "Ethereum",
      circulating: 120.7e6,
      maxSupply: null,
      desc: "智能合约公链，质押权益证明，DeFi / NFT 基础设施"
    },
    {
      code: "BNB",
      symbol: "BNBUSDT",
      name: "币安币",
      nameEn: "BNB",
      circulating: 137.7e6,
      maxSupply: null,
      desc: "币安生态代币，用于手续费抵扣与 BNB Chain"
    },
    {
      code: "SOL",
      symbol: "SOLUSDT",
      name: "索拉纳",
      nameEn: "Solana",
      circulating: 538e6,
      maxSupply: null,
      desc: "高性能公链，低手续费，生态覆盖支付、Meme 与 DeFi"
    },
    {
      code: "XRP",
      symbol: "XRPUSDT",
      name: "瑞波币",
      nameEn: "XRP",
      circulating: 59.8e9,
      maxSupply: 100e9,
      desc: "面向跨境支付清算，Ripple 网络核心资产"
    },
    {
      code: "DOGE",
      symbol: "DOGEUSDT",
      name: "狗狗币",
      nameEn: "Dogecoin",
      circulating: 150.8e9,
      maxSupply: null,
      desc: "最早的 Meme 币之一，社区驱动，无限增发"
    },
    {
      code: "ADA",
      symbol: "ADAUSDT",
      name: "艾达币",
      nameEn: "Cardano",
      circulating: 35.8e9,
      maxSupply: 45e9,
      desc: "学术导向公链，权益证明，强调形式化验证"
    },
    {
      code: "TRX",
      symbol: "TRXUSDT",
      name: "波场",
      nameEn: "TRON",
      circulating: 86.5e9,
      maxSupply: null,
      desc: "高吞吐公链，稳定币转账与内容应用使用广泛"
    },
    {
      code: "TON",
      symbol: "TONUSDT",
      name: "顿币",
      nameEn: "Toncoin",
      circulating: 2.49e9,
      maxSupply: 5.1e9,
      desc: "与 Telegram 生态结合的公链资产"
    },
    {
      code: "AVAX",
      symbol: "AVAXUSDT",
      name: "雪崩",
      nameEn: "Avalanche",
      circulating: 422e6,
      maxSupply: 720e6,
      desc: "兼容 EVM 的高性能公链，子网架构"
    },
    {
      code: "LINK",
      symbol: "LINKUSDT",
      name: "链环",
      nameEn: "Chainlink",
      circulating: 678e6,
      maxSupply: 1e9,
      desc: "去中心化预言机网络，为合约提供链下数据"
    },
    {
      code: "DOT",
      symbol: "DOTUSDT",
      name: "波卡",
      nameEn: "Polkadot",
      circulating: 1.52e9,
      maxSupply: null,
      desc: "异构多链协议，平行链共享安全"
    },
    {
      code: "LTC",
      symbol: "LTCUSDT",
      name: "莱特币",
      nameEn: "Litecoin",
      circulating: 76.3e6,
      maxSupply: 84e6,
      desc: "比特币早期分叉改良，区块时间更短"
    },
    {
      code: "BCH",
      symbol: "BCHUSDT",
      name: "比特币现金",
      nameEn: "Bitcoin Cash",
      circulating: 19.9e6,
      maxSupply: 21e6,
      desc: "比特币扩容分叉，强调链上大区块支付"
    },
    {
      code: "SUI",
      symbol: "SUIUSDT",
      name: "Sui",
      nameEn: "Sui",
      circulating: 3.47e9,
      maxSupply: 10e9,
      desc: "Move 语言公链，面向对象的并行执行模型"
    }
  ];

  const BINANCE_HOSTS = [
    "https://data-api.binance.vision",
    "https://api.binance.com",
    "https://api1.binance.com",
    "https://api2.binance.com"
  ];

  function cryptoMetaOf(code) {
    const key = String(code || "").trim().toUpperCase();
    return CRYPTO_COINS.find((c) => c.code === key) || null;
  }

  async function fetchBinanceJson(pathWithQuery) {
    let lastError = null;
    for (let i = 0; i < BINANCE_HOSTS.length; i++) {
      try {
        const resp = await fetch(BINANCE_HOSTS[i] + pathWithQuery, {
          headers: { Accept: "application/json" }
        });
        if (!resp.ok) {
          lastError = new Error("虚拟币行情请求失败");
          continue;
        }
        const json = await resp.json();
        if (json && typeof json.code === "number" && json.code < 0) {
          lastError = new Error(json.msg || "虚拟币行情请求失败");
          continue;
        }
        return json;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("虚拟币行情请求失败");
  }

  function mapCryptoTicker(item, meta) {
    const price = Number(item?.lastPrice);
    const change = Number(item?.priceChangePercent);
    const changeAmt = Number(item?.priceChange);
    const open = Number(item?.openPrice);
    const high = Number(item?.highPrice);
    const low = Number(item?.lowPrice);
    const preClose = Number(item?.prevClosePrice);
    const volume = Number(item?.volume);
    const amount = Number(item?.quoteVolume);
    const trades = Number(item?.count);
    const live = Number.isFinite(price) ? price : null;
    const circulating = meta.circulating || null;
    return {
      code: meta.code,
      symbol: meta.symbol,
      name: meta.name,
      nameEn: meta.nameEn,
      desc: meta.desc,
      market: "CRYPTO",
      price: live,
      change: Number.isFinite(change) ? round2(change) : null,
      changeAmt: Number.isFinite(changeAmt) ? changeAmt : null,
      open: Number.isFinite(open) ? open : null,
      high: Number.isFinite(high) ? high : null,
      low: Number.isFinite(low) ? low : null,
      preClose: Number.isFinite(preClose) ? preClose : null,
      volume: Number.isFinite(volume) ? volume : null,
      amount: Number.isFinite(amount) ? amount : null,
      trades: Number.isFinite(trades) ? trades : null,
      circulating,
      maxSupply: meta.maxSupply,
      marketCap:
        live != null && circulating ? live * circulating : null
    };
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function formatLocalDateTime(ms) {
    const d = new Date(ms);
    return {
      date:
        d.getFullYear() +
        "-" +
        pad2(d.getMonth() + 1) +
        "-" +
        pad2(d.getDate()),
      time: pad2(d.getHours()) + ":" + pad2(d.getMinutes())
    };
  }

  function mapBinanceKlines(rows, kind = "day") {
    return (Array.isArray(rows) ? rows : [])
      .map((row) => {
        const openTime = Number(row?.[0]);
        const high = Number(row?.[2]);
        const low = Number(row?.[3]);
        const close = Number(row?.[4]);
        const volume = Number(row?.[5]);
        if (!Number.isFinite(openTime) || !Number.isFinite(close)) return null;
        const { date, time } = formatLocalDateTime(openTime);
        return {
          date,
          time,
          close,
          high: Number.isFinite(high) ? high : close,
          low: Number.isFinite(low) ? low : close,
          volume: Number.isFinite(volume) ? volume : 0,
          label: kind === "hour" ? time : date.slice(5)
        };
      })
      .filter(Boolean);
  }

  function mapBinanceDailyKlines(rows) {
    return mapBinanceKlines(rows, "day");
  }

  function calcReturnByDays(klines, days) {
    if (!klines?.length) return null;
    const last = klines[klines.length - 1];
    const baseDate = parseDate(last.date);
    if (Number.isNaN(baseDate.getTime())) return null;
    const target = toDateStr(
      new Date(baseDate.getTime() - Number(days) * 24 * 3600 * 1000)
    );
    const base = findKlineOnOrBefore(klines, target) || klines[0];
    return calcReturnFromBase(last, base);
  }

  async function loadCryptoQuotes() {
    const symbols = CRYPTO_COINS.map((c) => c.symbol);
    const path =
      "/api/v3/ticker/24hr?symbols=" +
      encodeURIComponent(JSON.stringify(symbols));
    const rows = await fetchBinanceJson(path);
    const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
    const bySymbol = {};
    list.forEach((item) => {
      if (item?.symbol) bySymbol[item.symbol] = item;
    });
    const mapped = CRYPTO_COINS.map((meta) => {
      const item = bySymbol[meta.symbol];
      return item ? mapCryptoTicker(item, meta) : null;
    }).filter(Boolean);
    if (!mapped.length) throw new Error("暂无虚拟币行情");
    return {
      list: mapped,
      sub: "主流币种 · USDT 计价 · 币安现货"
    };
  }

  async function loadCryptoDetail(code) {
    const meta = cryptoMetaOf(code);
    if (!meta) throw new Error("暂不支持该虚拟币");

    const tickerPath = "/api/v3/ticker/24hr?symbol=" + encodeURIComponent(meta.symbol);
    const klinePath =
      "/api/v3/klines?symbol=" +
      encodeURIComponent(meta.symbol) +
      "&interval=1d&limit=400";
    const hourPath =
      "/api/v3/klines?symbol=" +
      encodeURIComponent(meta.symbol) +
      "&interval=1h&limit=200";

    const [tickerResult, klineResult, hourResult] = await Promise.allSettled([
      fetchBinanceJson(tickerPath),
      fetchBinanceJson(klinePath),
      fetchBinanceJson(hourPath)
    ]);

    if (tickerResult.status !== "fulfilled") {
      throw tickerResult.reason || new Error("暂无虚拟币行情");
    }

    const quote = mapCryptoTicker(tickerResult.value, meta);
    const klines =
      klineResult.status === "fulfilled"
        ? mapBinanceDailyKlines(klineResult.value)
        : [];
    const hours =
      hourResult.status === "fulfilled"
        ? mapBinanceKlines(hourResult.value, "hour")
        : [];
    const returns = calcPeriodReturns(klines);
    if (quote.change != null) returns.day = quote.change;
    returns["1w"] = calcReturnByDays(klines, 7);

    const highs = klines.map((k) => k.high).filter((n) => n != null);
    const lows = klines.map((k) => k.low).filter((n) => n != null);
    const yearHigh = highs.length ? Math.max(...highs) : quote.high;
    const yearLow = lows.length ? Math.min(...lows) : quote.low;

    const periods = [
      { key: "day", title: "近24小时", change: returns.day },
      { key: "1w", title: "近1周", change: returns["1w"] },
      { key: "1m", title: "近1月", change: returns["1m"] },
      { key: "3m", title: "近3月", change: returns["3m"] },
      { key: "ytd", title: "今年以来", change: returns.ytd },
      { key: "1y", title: "近1年", change: returns["1y"] }
    ];

    return {
      quote: {
        ...quote,
        yearHigh: yearHigh ?? null,
        yearLow: yearLow ?? null
      },
      periods,
      klines,
      hours,
      chart: klines.map((k) => ({ date: k.date, nav: k.close, volume: k.volume }))
    };
  }

  /**
   * 开放式基金阶段涨幅排行
   * period: month=近1月, 3m=近3月, 6m=近6月, 1y=近1年
   *
   * 浏览器直连东财数据中心 RPT_FUND_RANK（CORS *，不走天天基金 App 风控）。
   */
  const FUND_RANK_PERIOD = {
    month: { sort: "CHANGE_MONTH", field: "CHANGE_MONTH", label: "近1月" },
    "3m": { sort: "CHANGE_3MONTHS", field: "CHANGE_3MONTHS", label: "近3月" },
    "6m": { sort: "CHANGE_6MONTHS", field: "CHANGE_6MONTHS", label: "近6月" },
    "1y": { sort: "CHANGE_YEAR", field: "CHANGE_YEAR", label: "近1年" }
  };

  const FUND_RANK_DC_HOSTS = [
    "https://datacenter.eastmoney.com/securities/api/data/v1/get",
    "https://datacenter-web.eastmoney.com/api/data/v1/get"
  ];

  /**
   * 东财搜索接口，支持按代码或名称模糊搜索股票/基金
   */
  async function searchEastMoney(keyword, type, count) {
    const kw = String(keyword || "").trim();
    if (!kw) return [];
    const url =
      "https://searchapi.eastmoney.com/api/suggest/get" +
      "?input=" +
      encodeURIComponent(kw) +
      "&type=" +
      (type || "14") +
      "&count=" +
      (count || 10) +
      "&token=D43BF722C8E33BDC906FB84D85E326E8&_=" +
      Date.now();
    const resp = await fetch(url, {
      headers: { Accept: "application/json" },
      signal: abortTimeout(5000)
    });
    if (!resp.ok) return [];
    const json = await resp.json();
    const list = json?.QuotationCodeTable?.Data || [];
    return Array.isArray(list) ? list : [];
  }

  /**
   * 东财搜索接口（JSONP），支持按代码或名称模糊搜索全市场股票/基金
   */
  function searchEastMoneyJsonp(keyword, type, count) {
    const kw = String(keyword || "").trim();
    if (!kw) return Promise.resolve([]);
    const cbName = "_esCb_" + Date.now() + "_" + Math.floor(Math.random() * 100000);
    const url =
      "https://searchapi.eastmoney.com/api/suggest/get" +
      "?input=" +
      encodeURIComponent(kw) +
      "&type=" +
      (type || "14") +
      "&count=" +
      (count || 20) +
      "&token=D43BF722C8E33BDC906FB84D85E326E8" +
      "&cb=" +
      cbName +
      "&_=" +
      Date.now();

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        cleanup();
        resolve([]);
      }, 5000);

      function cleanup() {
        clearTimeout(timer);
        try { delete global[cbName]; } catch { global[cbName] = undefined; }
        if (script.parentNode) script.parentNode.removeChild(script);
      }

      global[cbName] = function (data) {
        cleanup();
        const list = data?.QuotationCodeTable?.Data || [];
        resolve(Array.isArray(list) ? list : []);
      };

      const script = document.createElement("script");
      script.src = url;
      script.onerror = function () {
        cleanup();
        resolve([]);
      };
      document.head.appendChild(script);
    });
  }

  /**
   * 通过代码或名称搜索股票并返回匹配结果列表
   * 通过 JSONP 搜索全市场
   */
  async function searchStockList(keyword, marketType) {
    const kw = String(keyword || "").trim();
    if (!kw) return [];

    const marketCodeMap = {
      CN: ["1", "0"],
      US: ["105", "106"],
      HK: ["116"],
      JP: ["176"],
      KR: ["177"]
    };
    const validMarkets = marketCodeMap[marketType] || [];

    const results = await searchEastMoneyJsonp(kw, "14", 20);
    if (results.length) {
      return results
        .filter((r) => r.Code && validMarkets.includes(String(r.MktNum || "")))
        .map((r) => ({
          code: String(r.Code).trim(),
          name: String(r.Name || r.Code).trim(),
          market: Number(r.MktNum)
        }));
    }

    const fsMap = {
      CN: "m:0+t:6,m:0+t:80,m:1+t:2,m:1+t:23,m:0+t:81+s:2048",
      US: "m:105,m:106",
      HK: "m:116+t:3,m:116+t:4",
      JP: "m:176",
      KR: "m:177"
    };
    const fs = fsMap[marketType];
    if (!fs) return [];

    try {
      const { list } = await fetchEastClist({
        fs,
        fields: "f12,f13,f14,f2,f3",
        pn: 1,
        pz: 100,
        po: 1
      });
      const lower = kw.toLowerCase();
      return (Array.isArray(list) ? list : [])
        .filter((item) => {
          const name = String(item.f14 || "").toLowerCase();
          const code = String(item.f12 || "");
          return name.includes(lower) || code.includes(kw);
        })
        .slice(0, 10)
        .map((item) => ({
          code: String(item.f12 || "").trim(),
          name: String(item.f14 || item.f12 || "").trim(),
          market: Number(item.f13)
        }));
    } catch {
      return [];
    }
  }

  /**
   * 通过代码或名称搜索基金
   * 通过 JSONP 搜索全市场
   */
  async function searchFundList(keyword) {
    const kw = String(keyword || "").trim();
    if (!kw) return [];

    if (/^\d{6}$/.test(kw)) {
      try {
        const row = await fetchFundDcDetailRow(kw);
        const q = mapFundQuoteFromDcRow(row, kw);
        return [{ code: q.code, name: q.name }];
      } catch {
        return [];
      }
    }

    const results = await searchEastMoneyJsonp(kw, "11", 20);
    if (results.length) {
      return results
        .filter((r) => r.Code && /^\d{6}$/.test(String(r.Code).trim()))
        .map((r) => ({
          code: String(r.Code).trim(),
          name: String(r.Name || r.Code).trim()
        }));
    }

    try {
      const rankData = await loadOpenFundRank("month", 100);
      const list = rankData?.list || [];
      const lower = kw.toLowerCase();
      return list
        .filter((item) => {
          const name = String(item.name || "").toLowerCase();
          const code = String(item.code || "");
          return name.includes(lower) || code.includes(kw);
        })
        .slice(0, 10)
        .map((item) => ({ code: item.code, name: item.name }));
    } catch {
      return [];
    }
  }

  function parseFundRankPct(raw) {
    if (raw == null || raw === "" || raw === "-" || raw === "--") return null;
    const n = Number(raw);
    return Number.isNaN(n) ? null : round2(n);
  }

  function mapFundDcRankRows(rows, meta, period, take) {
    const seen = new Set();
    return (Array.isArray(rows) ? rows : [])
      .map((row) => {
        const code = String(row?.SECURITY_CODE || "").trim();
        if (!code || seen.has(code)) return null;
        const change = parseFundRankPct(row[meta.field]);
        if (change == null) return null;
        seen.add(code);
        const nav = Number(row.PER_NAV);
        const dateRaw = String(row.NAV_DATE || "");
        return {
          code,
          name: String(row.FUND_NAME || code),
          date: dateRaw.slice(0, 10),
          nav: Number.isNaN(nav) ? null : nav,
          dayChange: parseFundRankPct(row.CHANGE),
          change,
          period,
          periodLabel: meta.label
        };
      })
      .filter(Boolean)
      .slice(0, take);
  }

  async function loadOpenFundRankFromDataCenter(period, take, meta) {
    const params = {
      reportName: "RPT_FUND_RANK",
      columns:
        "SECURITY_CODE,FUND_NAME,PER_NAV,CHANGE,CHANGE_MONTH,CHANGE_3MONTHS,CHANGE_6MONTHS,CHANGE_YEAR,NAV_DATE,FUND_TYPE,OPERATE_MODE",
      filter: '(FUND_TYPE<>"全部")',
      pageNumber: "1",
      // 多取一些，去重「全部/分类」重复行后仍够 take
      pageSize: String(Math.min(100, Math.max(take * 3, take))),
      sortTypes: "-1",
      sortColumns: meta.sort,
      source: "WEB",
      client: "WEB",
      _: String(Date.now())
    };
    const qs = buildQuery(params);
    let lastError = null;

    for (let i = 0; i < FUND_RANK_DC_HOSTS.length; i++) {
      try {
        const resp = await fetch(FUND_RANK_DC_HOSTS[i] + "?" + qs, {
          headers: { Accept: "application/json" }
        });
        if (!resp.ok) {
          lastError = new Error("基金排行请求失败（" + resp.status + "）");
          continue;
        }
        const json = await resp.json();
        if (!json?.success) {
          lastError = new Error(json?.message || "基金排行暂不可用");
          continue;
        }
        const list = mapFundDcRankRows(json?.result?.data, meta, period, take);
        if (!list.length) {
          lastError = new Error("暂无基金排行数据");
          continue;
        }
        return {
          list,
          total: Number(json?.result?.count) || list.length,
          period,
          periodLabel: meta.label
        };
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("基金排行加载失败");
  }

  async function loadOpenFundRank(period = "month", limit = 20) {
    const meta = FUND_RANK_PERIOD[period] || FUND_RANK_PERIOD.month;
    const take = Math.max(1, Math.min(50, Number(limit) || 20));
    const resolvedPeriod = period in FUND_RANK_PERIOD ? period : "month";
    return loadOpenFundRankFromDataCenter(resolvedPeriod, take, meta);
  }

  /**
   * 基金详情（概况 / 阶段涨幅 / 持仓代码 / 历史净值）
   * 浏览器直连：
   *   1) 东财数据中心 RPT_FUND_RANK + pingzhongdata.js（稳，不依赖本地代理）
   *   2) 可选增强：fundmobapi 累计净值（有 CORS，偶发风控则跳过）
   */
  const FUND_DETAIL_PERIODS = [
    { key: "Z", title: "近1周", field: "CHANGE_7DAYS" },
    { key: "Y", title: "近1月", field: "CHANGE_MONTH" },
    { key: "3Y", title: "近3月", field: "CHANGE_3MONTHS" },
    { key: "6Y", title: "近6月", field: "CHANGE_6MONTHS" },
    { key: "1N", title: "近1年", field: "CHANGE_YEAR" },
    { key: "2Y", title: "近2年", field: "CHANGE_2YEARS" },
    { key: "3N", title: "近3年", field: "CHANGE_3YEARS" },
    { key: "5N", title: "近5年", field: "CHANGE_5YEARS" },
    { key: "JN", title: "今年来", field: "CHANGE_YIELD" },
    { key: "LN", title: "成立来", field: "CHANGE_FOUNDLD" }
  ];

  function fmtFundDateMs(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n)) return "";
    // 东财净值点多为北京时间零点的 UTC 毫秒
    return new Date(n + 8 * 3600 * 1000).toISOString().slice(0, 10);
  }

  function fundDetailDeviceId() {
    const key = "fund_detail_device_v1";
    try {
      const saved = localStorage.getItem(key);
      if (saved && saved.length >= 8) return saved;
    } catch {
      /* ignore */
    }
    const id =
      "web-" +
      Math.random().toString(16).slice(2) +
      Date.now().toString(16);
    try {
      localStorage.setItem(key, id);
    } catch {
      /* ignore */
    }
    return id;
  }

  async function fetchFundDcDetailRow(fundCode) {
    const params = {
      reportName: "RPT_FUND_RANK",
      columns: "ALL",
      filter: `(SECURITY_CODE="${fundCode}")(FUND_TYPE<>"全部")`,
      pageNumber: "1",
      pageSize: "5",
      source: "WEB",
      client: "WEB",
      _: String(Date.now())
    };
    const qs = buildQuery(params);
    let lastError = null;
    for (let i = 0; i < FUND_RANK_DC_HOSTS.length; i++) {
      try {
        const resp = await fetch(FUND_RANK_DC_HOSTS[i] + "?" + qs, {
          headers: { Accept: "application/json" }
        });
        if (!resp.ok) {
          lastError = new Error("基金概况请求失败（" + resp.status + "）");
          continue;
        }
        const json = await resp.json();
        if (!json?.success) {
          lastError = new Error(json?.message || "基金概况暂不可用");
          continue;
        }
        const rows = Array.isArray(json?.result?.data) ? json.result.data : [];
        const row =
          rows.find((x) => x && x.OPERATE_MODE) ||
          rows.find((x) => x && x.SECURITY_CODE) ||
          null;
        if (!row) {
          lastError = new Error("暂无该基金概况");
          continue;
        }
        return row;
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("基金概况加载失败");
  }

  function normalizeFundCode(code) {
    const raw = String(code || "").trim().replace(/\D/g, "");
    if (!raw) return "";
    return raw.padStart(6, "0").slice(-6);
  }

  function mapFundQuoteFromDcRow(row, fallbackCode) {
    const code = String(row?.SECURITY_CODE || fallbackCode || "").trim();
    const nav = Number(row?.PER_NAV);
    const dateRaw = String(row?.NAV_DATE || "");
    return {
      code,
      name: String(row?.FUND_NAME || code),
      nav: Number.isNaN(nav) ? null : nav,
      dayChange: parseFundRankPct(row?.CHANGE),
      date: dateRaw.slice(0, 10)
    };
  }

  async function fetchFundDcRowsByCodes(codes) {
    const unique = [...new Set((codes || []).map(String).filter(Boolean))];
    if (!unique.length) return [];
    const orFilter = unique.map((c) => `SECURITY_CODE="${c}"`).join(" or ");
    const params = {
      reportName: "RPT_FUND_RANK",
      columns:
        "SECURITY_CODE,FUND_NAME,PER_NAV,CHANGE,NAV_DATE,FUND_TYPE,OPERATE_MODE",
      filter: `(${orFilter})(FUND_TYPE<>"全部")`,
      pageNumber: "1",
      pageSize: String(Math.min(100, Math.max(unique.length * 3, unique.length))),
      source: "WEB",
      client: "WEB",
      _: String(Date.now())
    };
    const qs = buildQuery(params);
    let lastError = null;
    for (let i = 0; i < FUND_RANK_DC_HOSTS.length; i++) {
      try {
        const resp = await fetch(FUND_RANK_DC_HOSTS[i] + "?" + qs, {
          headers: { Accept: "application/json" }
        });
        if (!resp.ok) {
          lastError = new Error("基金行情请求失败（" + resp.status + "）");
          continue;
        }
        const json = await resp.json();
        if (!json?.success) {
          lastError = new Error(json?.message || "基金行情暂不可用");
          continue;
        }
        return Array.isArray(json?.result?.data) ? json.result.data : [];
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("基金行情加载失败");
  }

  async function loadFundQuotes(codes) {
    const list = [
      ...new Set(
        (codes || [])
          .map(normalizeFundCode)
          .filter((c) => /^\d{6}$/.test(c))
      )
    ];
    const quotes = {};
    if (!list.length) return quotes;

    const chunkSize = 20;
    for (let i = 0; i < list.length; i += chunkSize) {
      const chunk = list.slice(i, i + chunkSize);
      try {
        const rows = await fetchFundDcRowsByCodes(chunk);
        const seen = new Set();
        rows.forEach((row) => {
          const q = mapFundQuoteFromDcRow(row);
          if (!q.code || seen.has(q.code)) return;
          seen.add(q.code);
          quotes[q.code] = q;
        });
      } catch {
        await Promise.all(
          chunk.map(async (code) => {
            try {
              const row = await fetchFundDcDetailRow(code);
              quotes[code] = mapFundQuoteFromDcRow(row, code);
            } catch {
              quotes[code] = {
                code,
                name: code,
                nav: null,
                dayChange: null,
                date: ""
              };
            }
          })
        );
      }
    }

    list.forEach((code) => {
      if (!quotes[code]) {
        quotes[code] = {
          code,
          name: code,
          nav: null,
          dayChange: null,
          date: ""
        };
      }
    });
    return quotes;
  }

  async function resolveFund(code) {
    const fundCode = normalizeFundCode(code);
    if (!/^\d{6}$/.test(fundCode)) throw new Error("请输入 6 位基金代码");
    const row = await fetchFundDcDetailRow(fundCode);
    return mapFundQuoteFromDcRow(row, fundCode);
  }

  let pingzhongChain = Promise.resolve();

  function loadFundPingzhongPack(fundCode, timeoutMs = 12000) {
    const run = () =>
      new Promise((resolve, reject) => {
        const keys = [
          "fS_name",
          "fS_code",
          "syl_1y",
          "syl_3y",
          "syl_6y",
          "syl_1n",
          "Data_netWorthTrend",
          "stockCodesNew",
          "Data_currentFundManager"
        ];
        const saved = {};
        keys.forEach((k) => {
          saved[k] = global[k];
          try {
            delete global[k];
          } catch {
            global[k] = undefined;
          }
        });

        const script = document.createElement("script");
        script.charset = "utf-8";
        script.src =
          "https://fund.eastmoney.com/pingzhongdata/" +
          fundCode +
          ".js?_=" +
          Date.now();

        const timer = setTimeout(() => {
          cleanup(true);
          reject(new Error("净值走势加载超时"));
        }, timeoutMs);

        function restore() {
          keys.forEach((k) => {
            if (saved[k] === undefined) {
              try {
                delete global[k];
              } catch {
                global[k] = undefined;
              }
            } else {
              global[k] = saved[k];
            }
          });
        }

        function cleanup(failed) {
          clearTimeout(timer);
          script.onload = null;
          script.onerror = null;
          script.remove();
          if (failed) restore();
        }

        script.onload = () => {
          try {
            const pack = {
              name: global.fS_name != null ? String(global.fS_name) : "",
              code: global.fS_code != null ? String(global.fS_code) : fundCode,
              syl_1y: global.syl_1y,
              syl_3y: global.syl_3y,
              syl_6y: global.syl_6y,
              syl_1n: global.syl_1n,
              trend: Array.isArray(global.Data_netWorthTrend)
                ? global.Data_netWorthTrend.slice()
                : [],
              stockCodesNew: Array.isArray(global.stockCodesNew)
                ? global.stockCodesNew.slice()
                : [],
              managers: Array.isArray(global.Data_currentFundManager)
                ? global.Data_currentFundManager.slice()
                : []
            };
            restore();
            cleanup(false);
            resolve(pack);
          } catch (err) {
            cleanup(true);
            reject(err);
          }
        };

        script.onerror = () => {
          cleanup(true);
          reject(new Error("净值走势脚本加载失败"));
        };

        document.head.appendChild(script);
      });

    const next = pingzhongChain.then(run, run);
    pingzhongChain = next.then(
      () => {},
      () => {}
    );
    return next;
  }

  function mapFundDetailFromDcRow(row, fundCode) {
    const nav = Number(row?.PER_NAV);
    const scaleRaw = Number(row?.FUND_SCALE);
    return {
      code: String(row?.SECURITY_CODE || fundCode),
      name: String(row?.FUND_NAME || fundCode),
      type: row?.FUND_TYPE || "",
      company: row?.ORG_NAME || "",
      theme: "",
      establishDate: String(row?.START_DATE || "").slice(0, 10),
      navDate: String(row?.NAV_DATE || "").slice(0, 10),
      nav: Number.isNaN(nav) ? null : nav,
      accNav: null,
      dayChange: parseFundRankPct(row?.CHANGE),
      buyStatus: "",
      redeemStatus: "",
      riskLevel: row?.RISK_LEVE || "",
      bench: "",
      scale:
        Number.isNaN(scaleRaw) || scaleRaw <= 0
          ? null
          : round2(scaleRaw / 1e8),
      scaleDate: "",
      comment: ""
    };
  }

  function mapFundDetailPeriodsFromDc(row) {
    return FUND_DETAIL_PERIODS.map((meta) => ({
      key: meta.key,
      title: meta.title,
      change: parseFundRankPct(row?.[meta.field]),
      avg: null,
      hs300: null,
      rank: ""
    })).filter((x) => x.change != null);
  }

  function mapFundDetailFromPingzhong(pack, fundCode) {
    const last = pack?.trend?.length
      ? pack.trend[pack.trend.length - 1]
      : null;
    const nav = last != null ? Number(last.y) : null;
    return {
      code: String(pack?.code || fundCode),
      name: String(pack?.name || fundCode),
      type: "",
      company: "",
      theme: "",
      establishDate: "",
      navDate: last ? fmtFundDateMs(last.x) : "",
      nav: Number.isNaN(nav) ? null : nav,
      accNav: null,
      dayChange: parseFundRankPct(last?.equityReturn),
      buyStatus: "",
      redeemStatus: "",
      riskLevel: "",
      bench: "",
      scale: null,
      scaleDate: "",
      comment: ""
    };
  }

  function mapFundDetailPeriodsFromPingzhong(pack) {
    const pairs = [
      { key: "Y", title: "近1月", raw: pack?.syl_1y },
      { key: "3Y", title: "近3月", raw: pack?.syl_3y },
      { key: "6Y", title: "近6月", raw: pack?.syl_6y },
      { key: "1N", title: "近1年", raw: pack?.syl_1n }
    ];
    return pairs
      .map((x) => ({
        key: x.key,
        title: x.title,
        change: parseFundRankPct(x.raw),
        avg: null,
        hs300: null,
        rank: ""
      }))
      .filter((x) => x.change != null);
  }

  function mapFundNavFromPingzhong(trend) {
    return (Array.isArray(trend) ? trend : [])
      .map((row) => {
        const nav = Number(row?.y);
        return {
          date: fmtFundDateMs(row?.x),
          nav: Number.isNaN(nav) ? null : nav,
          accNav: null,
          dayChange: parseFundRankPct(row?.equityReturn)
        };
      })
      .filter((x) => x.date && x.nav != null);
  }

  function mapFundHoldingsFromPingzhong(stockCodesNew) {
    const list = (Array.isArray(stockCodesNew) ? stockCodesNew : [])
      .map((sec, i) => {
        const raw = String(sec || "").trim();
        if (!raw) return null;

        let market = null;
        let code = "";
        const dotted = raw.match(/^(\d+)\.([A-Za-z0-9]+)$/);
        if (dotted) {
          market = Number(dotted[1]);
          code = dotted[2];
        } else if (/^\d{6}$/.test(raw)) {
          // 东财韩股常不带 177. 前缀，如 000660 / 005930
          market = 177;
          code = raw;
        } else if (/^\d{1,4}$/.test(raw) || /^\d{2,4}[A-Za-z][0-9A-Za-z]*$/.test(raw)) {
          // 东财日股常不带 176. 前缀，如 7203 / 285A
          market = 176;
          code = raw;
        } else if (/^[A-Za-z][A-Za-z0-9._\-]{0,9}$/.test(raw)) {
          market = 105;
          code = raw;
        } else {
          return null;
        }

        if (market === 105 || market === 106) {
          code = code.toUpperCase();
        } else if (market === 176) {
          code = normalizeJpCode(code);
        } else if (market === 177) {
          code = normalizeKrCode(code);
        } else if (
          (market === 0 || market === 1) &&
          /^\d+$/.test(code) &&
          code.length < 6
        ) {
          code = code.padStart(6, "0");
        } else if (market === 116 && /^\d+$/.test(code) && code.length < 5) {
          code = code.padStart(5, "0");
        }
        if (!code) return null;

        return {
          rank: i + 1,
          code,
          name: code,
          market,
          sector: ""
        };
      })
      .filter(Boolean);
    return { asOf: "", list };
  }

  /** 按市场号规范化基金持仓代码 */
  function normalizeFundHoldingCode(raw, market) {
    let code = String(raw || "").trim();
    if (!code) return "";
    if (market === 105 || market === 106 || market === 107) {
      code = code.toUpperCase();
    } else if (market === 116) {
      code = normalizeHkCode(code);
    } else if (market === 176) {
      code = normalizeJpCode(code);
    } else if (market === 177) {
      code = normalizeKrCode(code);
    } else if (market === 0 || market === 1) {
      code = normalizeCnCode(code);
    }
    return code;
  }

  /** 基金持仓接口的市场号兜底（TEXCH 为老市场号） */
  function fundStockMarketOf(row, marketByCode) {
    const rawCode = String(row?.GPDM || "").trim();
    const fromPingzhong = rawCode
      ? marketByCode?.get(rawCode.toUpperCase())
      : null;
    if (fromPingzhong != null) return fromPingzhong;

    const newTexch = Number(row?.NEWTEXCH);
    if (Number.isFinite(newTexch) && newTexch > 0) return newTexch;

    const texch = Number(row?.TEXCH);
    if (Number.isFinite(texch) && texch > 0) {
      if (texch === 1) return 1;
      if (texch === 5) return 116;
      if (texch === 7) return 105;
    }

    // 末级兜底：按代码形态推断（东财韩股/日股常不带市场前缀）
    if (/^\d{6}$/.test(rawCode)) return 177;
    if (/^\d{1,5}$/.test(rawCode)) return 176;
    return 105;
  }

  /** 基金持仓（天天基金 App 接口）：名称、占比、行业、披露日期一次拿全 */
  function mapFundHoldingsFromPosition(json, fallbackHoldings) {
    const rows = Array.isArray(json?.Datas?.fundStocks)
      ? json.Datas.fundStocks
      : [];
    const marketByCode = new Map(
      (fallbackHoldings?.list || []).map((h) => [
        String(h.code || "").toUpperCase(),
        h.market
      ])
    );

    const list = rows
      .map((row, i) => {
        const raw = String(row?.GPDM || "").trim();
        if (!raw) return null;
        const market = fundStockMarketOf(row, marketByCode);
        const code = normalizeFundHoldingCode(raw, market);
        if (!code) return null;

        const ratio = Number(String(row?.JZBL ?? "").replace("%", ""));
        const sector = String(row?.INDEXNAME || "").trim();
        return {
          rank: i + 1,
          code,
          name: String(row?.GPJC || code),
          market,
          ratio: Number.isFinite(ratio) ? ratio : null,
          sector: sector && sector !== "--" ? sector : "",
          changeType:
            row?.PCTNVCHGTYPE && row.PCTNVCHGTYPE !== "--"
              ? String(row.PCTNVCHGTYPE)
              : ""
        };
      })
      .filter(Boolean);

    return {
      asOf: String(json?.Expansion || "").slice(0, 10),
      list
    };
  }

  /** 解析东财基金档案页返回的持仓 HTML 片段 */
  function parseFundHoldingsFromF10Content(content) {
    let doc;
    try {
      doc = new DOMParser().parseFromString(String(content || ""), "text/html");
    } catch (_) {
      return { asOf: "", list: [] };
    }
    if (!doc) return { asOf: "", list: [] };

    const dateEl = doc.querySelector("font.px12");
    const asOf = String(dateEl?.textContent || "").trim().slice(0, 10);
    // fundf10 会同时返回最近几个季度，只取第一张表（最新报告期）
    const table = doc.querySelector("table");
    const rows = table ? Array.from(table.querySelectorAll("tbody tr")) : [];
    const list = rows
      .map((tr, i) => {
        const tds = tr.querySelectorAll("td");
        if (tds.length < 7) return null;
        const rawCode = String(tds[1].textContent || "").trim();
        if (!rawCode) return null;
        const name = String(tds[2].textContent || "").trim();
        const ratio = Number(
          String(tds[6].textContent || "").replace("%", "").trim()
        );

        let market = null;
        const link =
          tds[1].querySelector("a[href*='/r/']") ||
          tds[2].querySelector("a[href*='/r/']");
        if (link) {
          const matched = String(link.getAttribute("href") || "").match(
            /\/r\/(\d+)\./
          );
          if (matched) market = Number(matched[1]);
        }
        if (market == null) {
          const texch = tds[1]
            .querySelector("[data-texch]")
            ?.getAttribute("data-texch");
          const n = Number(texch);
          if (texch && Number.isFinite(n) && n > 0) market = n;
        }
        if (market == null) {
          market = fundStockMarketOf({ GPDM: rawCode }, null);
        }

        const code = normalizeFundHoldingCode(rawCode, market);
        if (!code) return null;
        return {
          rank: i + 1,
          code,
          name: name || code,
          market,
          ratio: Number.isFinite(ratio) ? ratio : null,
          sector: "",
          changeType: ""
        };
      })
      .filter(Boolean);

    return { asOf, list };
  }

  /**
   * 基金档案持仓：经本地 /api/fund-holdings 代理取 fundf10（避开 Referer 防盗链）
   * 返回名称、代码、市场、占净值比例、披露日期
   */
  async function loadFundHoldingsFromF10(fundCode, timeoutMs = 7000) {
    const resp = await fetch(
      "/api/fund-holdings?code=" + encodeURIComponent(fundCode),
      {
        headers: { Accept: "text/html" },
        signal: abortTimeout(timeoutMs)
      }
    );
    if (!resp.ok) {
      let message = "基金持仓加载失败（" + resp.status + "）";
      try {
        const body = await resp.json();
        if (body?.error) message = body.error;
      } catch (_) {
        /* ignore */
      }
      throw new Error(message);
    }
    const html = await resp.text();
    return parseFundHoldingsFromF10Content(html);
  }

  /** 用实时报价补全持仓股的最新价 / 涨跌幅（批量 ulist，一次请求） */
  async function enrichFundHoldingsQuotes(holdings) {
    const list = holdings?.list || [];
    if (!list.length) return holdings;
    try {
      const quotes = await loadQuotes(
        list.map((h) => ({ code: h.code, market: h.market, name: h.name }))
      );
      list.forEach((h) => {
        const q = quotes[quoteKey(h.code)] || quotes[h.code];
        if (!q) return;
        if (q.price != null) h.price = q.price;
        if (q.change != null && !Number.isNaN(Number(q.change))) {
          h.dayChange = Number(q.change);
        }
        if ((!h.name || h.name === h.code) && q.name) h.name = q.name;
      });
    } catch {
      /* 报价失败时保留持仓名称与占比，价格显示 -- */
    }
    return holdings;
  }

  function withTimeout(promise, ms, label) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error((label || "请求") + "超时")),
        ms
      );
      Promise.resolve(promise).then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  function mapFundMobNavHistory(rows) {
    return (Array.isArray(rows) ? rows : [])
      .map((row) => {
        const nav = Number(row.DWJZ);
        const accNav = Number(row.LJJZ);
        return {
          date: row.FSRQ || "",
          nav: Number.isNaN(nav) ? null : nav,
          accNav: Number.isNaN(accNav) ? null : accNav,
          dayChange: parseFundRankPct(row.JZZZL)
        };
      })
      .filter((x) => x.date && x.nav != null);
  }

  async function fetchFundMobJson(apiPath, extra) {
    const deviceid = fundDetailDeviceId();
    const url =
      "https://fundmobapi.eastmoney.com/FundMNewApi/" +
      apiPath +
      "?" +
      buildQuery({
        plat: "Iphone",
        product: "EFund",
        version: "6.5.5",
        AppVersion: "6.5.5",
        deviceid,
        MobileKey: deviceid,
        passportid: "0",
        OSVersion: "14.3",
        appType: "ttjj",
        userId: "",
        ...extra,
        _: String(Date.now())
      });
    const resp = await fetch(url, { headers: { Accept: "application/json" } });
    if (!resp.ok) throw new Error(apiPath + " 请求失败（" + resp.status + "）");
    const json = await resp.json();
    if (
      json?.Success === false ||
      (json?.ErrCode && Number(json.ErrCode) !== 0)
    ) {
      throw new Error(
        json?.ErrMsg || json?.ErrorMessage || apiPath + " 暂不可用"
      );
    }
    return json;
  }

  async function loadFundDetail(code) {
    const raw = String(code || "").trim().replace(/\D/g, "");
    if (!raw) throw new Error("缺少基金代码");
    const fundCode = raw.padStart(6, "0").slice(-6);
    const warnings = [];

    // 1) 先直连稳妥源：数据中心概况 + pingzhong 净值/持仓代码 + 档案持仓明细
    const [dcSettled, pzSettled, f10Settled, positionSettled] =
      await Promise.allSettled([
        fetchFundDcDetailRow(fundCode),
        loadFundPingzhongPack(fundCode),
        loadFundHoldingsFromF10(fundCode),
        withTimeout(
          fetchFundMobJson("FundMNInverstPosition", { FCODE: fundCode }),
          6000,
          "基金持仓"
        )
      ]);

    if (dcSettled.status !== "fulfilled" && pzSettled.status !== "fulfilled") {
      throw new Error(
        dcSettled.reason?.message ||
          pzSettled.reason?.message ||
          "基金详情加载失败"
      );
    }

    const dcRow =
      dcSettled.status === "fulfilled" ? dcSettled.value : null;
    const pz =
      pzSettled.status === "fulfilled" ? pzSettled.value : null;

    const basic = dcRow
      ? mapFundDetailFromDcRow(dcRow, fundCode)
      : mapFundDetailFromPingzhong(pz, fundCode);
    if (pz?.name && (!basic.name || basic.name === fundCode)) {
      basic.name = pz.name;
    }

    let periods = dcRow
      ? mapFundDetailPeriodsFromDc(dcRow)
      : mapFundDetailPeriodsFromPingzhong(pz);
    if (!periods.length && pz) {
      periods = mapFundDetailPeriodsFromPingzhong(pz);
    }

    // 净值优先用 pingzhong（不走 App 风控）
    let chart = [];
    let history = [];
    if (pz?.trend?.length) {
      const fromPz = mapFundNavFromPingzhong(pz.trend);
      chart = fromPz;
      history = fromPz.slice().reverse().slice(0, 30);
    }

    const fallbackHoldings = mapFundHoldingsFromPingzhong(pz?.stockCodesNew);
    let holdings = null;
    if (f10Settled.status === "fulfilled" && f10Settled.value?.list?.length) {
      holdings = f10Settled.value;
    } else if (positionSettled.status === "fulfilled") {
      holdings = mapFundHoldingsFromPosition(
        positionSettled.value,
        fallbackHoldings
      );
    }
    if (!holdings || !holdings.list.length) {
      holdings = fallbackHoldings;
    }

    // 2) 短超时直连 App 接口增强累计净值（失败不影响主流程），同时补全持仓行情
    const [mobBoost] = await Promise.all([
      Promise.allSettled([
        withTimeout(
          fetchFundMobJson("FundMNHisNetList", {
            FCODE: fundCode,
            pageIndex: "1",
            pageSize: "40"
          }),
          4500,
          "净值"
        ),
        withTimeout(
          fetchFundMobJson("FundMNPeriodIncrease", { FCODE: fundCode }),
          4500,
          "阶段涨幅"
        )
      ]),
      withTimeout(enrichFundHoldingsQuotes(holdings), 5000, "持仓行情").catch(
        () => holdings
      )
    ]);

    if (mobBoost[0].status === "fulfilled") {
      const mobHist = mapFundMobNavHistory(mobBoost[0].value?.Datas || []);
      if (mobHist.length) {
        // App 净值含累计净值，列表优先用它；走势图仍用 pingzhong 全量更平滑
        history = mobHist.slice(0, 30);
        if (!chart.length) chart = mobHist.slice().reverse();
      }
    }

    if (mobBoost[1].status === "fulfilled") {
      const rows = Array.isArray(mobBoost[1].value?.Datas)
        ? mobBoost[1].value.Datas
        : [];
      const titles = {
        Z: "近1周",
        Y: "近1月",
        "3Y": "近3月",
        "6Y": "近6月",
        "1N": "近1年",
        "2Y": "近2年",
        "3N": "近3年",
        "5N": "近5年",
        JN: "今年来",
        LN: "成立来"
      };
      const richPeriods = rows
        .map((row) => {
          const key = row.title || "";
          const title = titles[key] || key;
          if (!title) return null;
          return {
            key,
            title,
            change: parseFundRankPct(row.syl),
            avg: parseFundRankPct(row.avg),
            hs300: parseFundRankPct(row.hs300),
            rank: row.rank && row.sc ? `${row.rank}/${row.sc}` : ""
          };
        })
        .filter((x) => x && x.change != null);
      if (richPeriods.length) periods = richPeriods;
    }

    if (!history.length) warnings.push("历史净值加载失败");
    if (pzSettled.status !== "fulfilled" && !chart.length) {
      warnings.push("净值走势加载失败");
    }

    if (!basic?.name && basic?.nav == null) {
      throw new Error("暂无该基金详情");
    }

    return {
      code: fundCode,
      basic,
      periods,
      holdings,
      history: history.slice(0, 30),
      chart,
      warnings: warnings.filter(Boolean)
    };
  }

  global.MarketAPI = {
    quoteKey,
    normalizeCnCode,
    inferCnMarketCandidates,
    normalizeHkCode,
    normalizeJpCode,
    normalizeKrCode,
    loadQuotes,
    loadIntradayTrends,
    loadDailyKlines,
    loadStockQuoteDetail,
    loadQuoteDetails,
    loadStockProfile,
    getMarketKind,
    loadCnSectorBoards,
    loadCnRegionBoards,
    loadCnSectorStocks,
    loadCnStockRank,
    loadCnIndices,
    loadCnIndexHotStocks,
    loadCnIndexDayRank,
    loadCnIndexMarketCapRank,
    loadCnLimitUpDown,
    loadMarketOverview,
    resolveCnIndexBoard,
    loadUsIndices,
    loadUsFamousSectorStats,
    loadUsSectorStocks,
    loadUsStockRank,
    loadUsMarketBreadth,
    loadJpIndices,
    loadJpStockRank,
    loadJpMarketBreadth,
    loadKrIndices,
    loadKrStockRank,
    loadKrMarketBreadth,
    loadHkIndices,
    loadHkStockRank,
    loadHkMarketBreadth,
    loadMetalsQuotes,
    loadOilQuotes,
    loadFedRates,
    loadBondsQuotes,
    loadCryptoQuotes,
    loadCryptoDetail,
    loadOpenFundRank,
    loadFundDetail,
    loadFundQuotes,
    resolveFund,
    resolveStock,
    searchStockList,
    searchFundList,
    calcPeriodReturns,
    sliceKlinesForRange
  };
})(window);
