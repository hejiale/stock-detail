/**
 * 行情数据代理
 *
 * 浏览器直连东方财富 / 新浪 / 腾讯时常受系统代理、CORS、Referer 限制
 * （例如系统代理把请求转给不可用的节点，浏览器侧只能看到 "Failed to fetch"）。
 * 这里由本地服务端代取，浏览器只请求同源的 /api/market-proxy。
 */

const PROXY_HOST_SUFFIXES = [
  "eastmoney.com",
  "sina.com.cn",
  "sinajs.cn",
  "gtimg.cn",
  "newyorkfed.org",
  "binance.vision",
  "binance.com"
];

const REFERER_RULES = [
  ["eastmoney.com", "https://quote.eastmoney.com/"],
  ["sina.com.cn", "https://finance.sina.com.cn/"],
  ["sinajs.cn", "https://finance.sina.com.cn/"],
  ["gtimg.cn", "https://gu.qq.com/"],
  ["newyorkfed.org", "https://www.newyorkfed.org/"]
];

const REQUEST_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";

const UPSTREAM_TIMEOUT_MS = 10000;
const RETRYABLE_UPSTREAM_STATUS = new Set([
  403, 408, 425, 429, 500, 502, 503, 504
]);

function isAllowedHost(hostname) {
  const host = String(hostname || "").toLowerCase();
  return PROXY_HOST_SUFFIXES.some(
    (suffix) => host === suffix || host.endsWith("." + suffix)
  );
}

function refererFor(hostname) {
  const host = String(hostname || "").toLowerCase();
  const rule = REFERER_RULES.find(
    ([suffix]) => host === suffix || host.endsWith("." + suffix)
  );
  return rule ? rule[1] : "";
}

function timeoutSignal(ms) {
  if (
    typeof AbortSignal !== "undefined" &&
    typeof AbortSignal.timeout === "function"
  ) {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

function upstreamCandidates(target) {
  const urls = [target.href];
  const host = target.hostname.toLowerCase();
  if (
    target.protocol === "https:" &&
    (host === "eastmoney.com" || host.endsWith(".eastmoney.com"))
  ) {
    const fallback = new URL(target.href);
    fallback.protocol = "http:";
    urls.push(fallback.href);
  }
  return urls;
}

async function discardResponse(resp) {
  try {
    if (resp?.body) await resp.body.cancel();
  } catch {
    /* ignore */
  }
}

async function fetchUpstream(target) {
  const headers = {
    "User-Agent": REQUEST_UA,
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "Cache-Control": "no-cache",
    Pragma: "no-cache"
  };
  const referer = refererFor(target.hostname);
  if (referer) headers.Referer = referer;

  const candidates = upstreamCandidates(target);
  let lastError = null;
  let lastStatus = null;

  for (let index = 0; index < candidates.length; index += 1) {
    try {
      const upstream = await fetch(candidates[index], {
        headers,
        redirect: "follow",
        signal: timeoutSignal(UPSTREAM_TIMEOUT_MS)
      });
      if (
        RETRYABLE_UPSTREAM_STATUS.has(upstream.status) &&
        index < candidates.length - 1
      ) {
        lastStatus = upstream.status;
        await discardResponse(upstream);
        continue;
      }
      return upstream;
    } catch (err) {
      lastError = err;
    }
  }

  const error = new Error(
    lastError?.message ||
      (lastStatus ? `\u4e0a\u6e38\u63a5\u53e3\u8fd4\u56de ${lastStatus}` : "\u4e0a\u6e38\u63a5\u53e3\u8bf7\u6c42\u5931\u8d25")
  );
  error.upstreamStatus = lastStatus;
  error.attempts = candidates.length;
  throw error;
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Accept, Content-Type"
  });
  res.end(JSON.stringify(body));
}

/** 供 Vite / 静态服务共用的中间件处理函数 */
export async function handleMarketProxyRequest(url, res) {
  // 探测接口：前端据此判断当前是否由本地服务托管
  if (url.searchParams.get("ping") === "1") {
    sendJson(res, 200, { ok: true, runtime: process.version });
    return;
  }

  const raw = url.searchParams.get("url") || "";
  let target;
  try {
    target = new URL(raw);
  } catch {
    sendJson(res, 400, { error: "行情地址无效" });
    return;
  }

  if (
    (target.protocol !== "https:" && target.protocol !== "http:") ||
    !isAllowedHost(target.hostname)
  ) {
    sendJson(res, 403, { error: "不允许代理该地址" });
    return;
  }

  try {
    const upstream = await fetchUpstream(target);
    const body = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(upstream.status, {
      "Content-Type":
        upstream.headers.get("content-type") || "application/octet-stream",
      "Cache-Control": "no-store",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": "Accept, Content-Type"
    });
    res.end(body);
  } catch (err) {
    sendJson(res, 502, {
      error: String(err?.message || "\u884c\u60c5\u4ee3\u7406\u8bf7\u6c42\u5931\u8d25"),
      upstreamStatus: err?.upstreamStatus ?? null,
      attempts: err?.attempts ?? 0
    });
  }
}