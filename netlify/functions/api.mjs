/**
 * Netlify Functions 适配层
 *
 * server/ 下的业务处理函数是按 Node 原生 http 写的（Vercel / serve.mjs / Vite
 * 中间件共用同一套签名），Netlify Functions 2.0 拿到的是 Web Request/Response。
 * 这里做一次薄转换，业务代码一行不用改：
 *
 *   Web Request  → 伪 Node req（method / headers / socket.remoteAddress）
 *                → 伪 Node res（writeHead / write / end 收集输出）
 *   Netlify 返回  → 最后的 Response
 *
 * 路由映射与 serve.mjs、vercel.json 保持一致：
 *   /api/ai/chat         POST
 *   /api/ai/model        GET
 *   /api/market-proxy    GET
 *   /api/fund-holdings   GET
 *   /api/extra           GET
 *
 * 注意：Netlify 同步函数默认 10 秒超时，AI_CHAT_TIMEOUT_MS 必须小于该值，
 * 否则函数会被平台先掐断，前端只能看到 504/空响应。
 */

import { handleAiChatRequest, handleAiModelRequest } from "../../server/ai-chat.mjs";
import { handleMarketProxyRequest } from "../../server/market-proxy.mjs";
import { handleFundHoldingsRequest } from "../../server/fund-holdings.mjs";
import { handleExtraRequest } from "../../server/extra-data.mjs";

/** netlify.toml 会把 /api/* 重写到 /.netlify/functions/api/:splat，这里还原成原始路径 */
const FUNCTION_PREFIX = "/.netlify/functions/api";

function parseUrl(requestUrl) {
  try {
    return new URL(requestUrl);
  } catch {
    return new URL(requestUrl || "/", "https://netlify.local");
  }
}

function resolveApiPath(url) {
  const pathname = url.pathname;
  if (!pathname.startsWith(FUNCTION_PREFIX)) return pathname;
  const rest = pathname.slice(FUNCTION_PREFIX.length);
  if (!rest || rest === "/") return "/api";
  return `/api${rest}`;
}

function toText(chunk) {
  if (typeof chunk === "string") return chunk;
  if (Buffer.isBuffer(chunk)) return chunk.toString("utf8");
  if (chunk instanceof Uint8Array) return new TextDecoder().decode(chunk);
  return String(chunk);
}

/** 收集 Node 风格响应，最后统一转成 Web Response */
function createResponder() {
  let statusCode = 200;
  const headers = {};
  const chunks = [];

  const res = {
    setHeader(name, value) {
      headers[String(name).toLowerCase()] = String(value);
    },
    getHeader(name) {
      return headers[String(name).toLowerCase()];
    },
    writeHead(code, maybeHeaders) {
      statusCode = Number(code) || 200;
      if (maybeHeaders && typeof maybeHeaders === "object") {
        for (const [key, value] of Object.entries(maybeHeaders)) {
          headers[key.toLowerCase()] = String(value);
        }
      }
      return res;
    },
    write(chunk) {
      if (chunk !== undefined && chunk !== null) chunks.push(toText(chunk));
      return true;
    },
    end(chunk) {
      if (chunk !== undefined && chunk !== null) chunks.push(toText(chunk));
    }
  };

  return {
    res,
    toResponse() {
      // 204 / 304 不允许带 body
      const body = statusCode === 204 || statusCode === 304 ? null : chunks.join("");
      return new Response(body, { status: statusCode, headers });
    }
  };
}

/** Web Request → 业务函数需要的 Node 风格请求对象 */
function toNodeRequest(request, url) {
  const clientIp =
    request.headers.get("x-nf-client-connection-ip") ||
    request.headers.get("x-forwarded-for") ||
    "unknown";

  return {
    method: request.method,
    url: `${url.pathname}${url.search}`,
    headers: Object.fromEntries(request.headers),
    socket: { remoteAddress: clientIp }
  };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" }
  });
}

const ROUTES = {
  "/api/ai/chat": "chat",
  "/api/ai/model": "model",
  "/api/market-proxy": "market-proxy",
  "/api/fund-holdings": "fund-holdings",
  "/api/extra": "extra"
};

export default async function handler(request) {
  const url = parseUrl(request.url);
  const apiPath = resolveApiPath(url);
  const route = ROUTES[apiPath];

  if (!route) {
    return jsonResponse(404, { error: "接口不存在" });
  }

  const { res, toResponse } = createResponder();

  try {
    const nodeReq = toNodeRequest(request, url);

    if (route === "chat") {
      // 预先读出 body，走 bodyOverride 分支，避免依赖 Node 请求流
      const rawBody = await request.text();
      await handleAiChatRequest(nodeReq, res, rawBody);
    } else if (route === "model") {
      await handleAiModelRequest(nodeReq, res);
    } else if (route === "market-proxy") {
      await handleMarketProxyRequest(url, res);
    } else if (route === "fund-holdings") {
      await handleFundHoldingsRequest(url, res);
    } else {
      await handleExtraRequest(url, res);
    }
  } catch (error) {
    console.error("[netlify-api]", apiPath, error?.message || error);
    return jsonResponse(500, {
      error: `接口执行失败：${String(error?.message || "未知错误").slice(0, 120)}`
    });
  }

  return toResponse();
}