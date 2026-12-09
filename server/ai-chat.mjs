/**
 * AI 投研助手后端 · HTTP 层
 *
 * 这一层只做四件事：
 *   1. 读取 / 校验请求（JSON、大小、频率、消息清洗）
 *   2. 让 data-context 取回个股 / 基金的真实数据
 *   3. 让 agents 决定用哪个 Agent、拼出系统提示词
 *   4. 调用 OpenAI 兼容接口并返回结果
 *
 * Agent 提示词在 server/agents/*，行情取数在 server/market-data.mjs 与
 * server/fund-data.mjs，方法论在 server/skills/finance-methods.mjs，
 * 这里不再混放任何 Agent 业务逻辑。
 *
 * 环境变量：
 *   AI_CHAT_BASE_URL    OpenAI 兼容接口的 baseURL
 *   AI_CHAT_API_KEY     模型 API Key
 *   AI_CHAT_MODEL       模型 ID
 *   AI_CHAT_MODEL_NAME  页面展示名称（可选）
 *   AI_CHAT_MAX_TOKENS  最大输出 token（默认 2048）
 *   AI_CHAT_TIMEOUT_MS  请求超时（默认 90000）
 *   AI_CHAT_CONFIG      本地配置文件路径（可选）
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { cleanText } from "./text-utils.mjs";
import { resolveDataContext } from "./data-context.mjs";
import { buildMarketClockBlock } from "./market-clock.mjs";
import {
  DEFAULT_AGENT_ID,
  agentLabel,
  buildSystemPrompt,
  normalizeWatchlist,
  resolveAgentId
} from "./agents/index.mjs";

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH =
  process.env.AI_CHAT_CONFIG ||
  path.join(SERVER_DIR, "ai-chat.config.local.json");

const DEFAULT_BASE_URL =
  "https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1";
const DEFAULT_MODEL = "deepseek-v4.1-flash-1017";
const DEFAULT_MODEL_NAME = "DeepSeek V4.1 Flash 1017";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_MESSAGE_CHARS = 2000;
const MAX_HISTORY_MESSAGES = 16;
const MAX_PROMPT_CHARS = 12000;
const RATE_LIMIT_PER_MINUTE = 20;

function readLocalConfig() {
  try {
    const text = fs
      .readFileSync(CONFIG_PATH, "utf8")
      .replace(/^\uFEFF/, "");
    return JSON.parse(text);
  } catch {
    return {};
  }
}

const FILE_CONFIG = readLocalConfig();
const BASE_URL = String(
  process.env.AI_CHAT_BASE_URL ||
    FILE_CONFIG.baseURL ||
    DEFAULT_BASE_URL
).replace(/\/+$/, "");
const API_KEY = String(
  process.env.AI_CHAT_API_KEY || FILE_CONFIG.apiKey || ""
).trim();
const MODEL = String(
  process.env.AI_CHAT_MODEL || FILE_CONFIG.model || DEFAULT_MODEL
).trim();
const MODEL_NAME = String(
  process.env.AI_CHAT_MODEL_NAME ||
    FILE_CONFIG.modelName ||
    (MODEL === DEFAULT_MODEL ? DEFAULT_MODEL_NAME : MODEL)
).trim();
const PROVIDER_ID = String(
  FILE_CONFIG.providerID || "alibaba-token-plan-cn"
);
const MAX_TOKENS =
  Number(process.env.AI_CHAT_MAX_TOKENS || FILE_CONFIG.maxTokens) || 2048;
const REQUEST_TIMEOUT_MS =
  Number(process.env.AI_CHAT_TIMEOUT_MS || FILE_CONFIG.timeoutMs) ||
  (process.env.VERCEL ? 45000 : 90000);

const rateBuckets = new Map();

const MODEL_INFO = {
  providerID: PROVIDER_ID,
  modelID: MODEL,
  name: MODEL_NAME
};

const MISSING_KEY_MESSAGE =
  "未配置 AI 模型密钥，请在 server/ai-chat.config.local.json 中填写 apiKey，或设置 AI_CHAT_API_KEY 环境变量";

function sendJson(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(body));
}

function chatEndpoint() {
  return /\/chat\/completions$/.test(BASE_URL)
    ? BASE_URL
    : `${BASE_URL}/chat/completions`;
}

function extractContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((item) => (typeof item === "string" ? item : item?.text || ""))
      .join("");
  }
  return "";
}

async function fetchJson(url, options, timeoutMs) {
  const response = await fetch(url, {
    ...options,
    headers: {
      accept: "application/json",
      ...options.headers
    },
    signal: AbortSignal.timeout(timeoutMs)
  });

  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }

  if (!response.ok) {
    let rawMessage =
      data?.error?.message ||
      data?.message ||
      data?.error ||
      text ||
      response.statusText ||
      "请求失败";
    if (typeof rawMessage !== "string") {
      rawMessage = JSON.stringify(rawMessage);
    }
    const error = new Error(
      String(rawMessage).replace(/\s+/g, " ").trim().slice(0, 200)
    );
    error.status = response.status;
    throw error;
  }

  return data;
}

/** 调用模型；系统提示词由 agents 层拼好传进来 */
async function generateReply(systemPrompt, messages) {
  const data = await fetchJson(
    chatEndpoint(),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        messages: [
          { role: "system", content: systemPrompt },
          ...messages
        ],
        temperature: 0.7,
        max_tokens: MAX_TOKENS,
        stream: false
      })
    },
    REQUEST_TIMEOUT_MS
  );

  const choice = data?.choices?.[0];
  const reply = extractContent(choice?.message?.content).trim();
  if (!reply) {
    throw new Error(
      choice?.finish_reason === "length"
        ? "模型输出被长度限制截断，请重试"
        : "模型没有返回正文内容，请稍后重试"
    );
  }
  return reply;
}

function startSse(res) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
}

function sendSse(res, event, data) {
  try {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  } catch {
    /* 客户端已断开 */
  }
}

/** 流式调用模型，逐段把 delta 交给调用方 */
async function generateReplyStream(systemPrompt, messages, onDelta) {
  const response = await fetch(chatEndpoint(), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "text/event-stream",
      authorization: `Bearer ${API_KEY}`
    },
    body: JSON.stringify({
      model: MODEL,
      messages: [
        { role: "system", content: systemPrompt },
        ...messages
      ],
      temperature: 0.7,
      max_tokens: MAX_TOKENS,
      stream: true
    }),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const error = new Error(
      text.replace(/\s+/g, " ").trim().slice(0, 200) ||
        `模型返回 ${response.status}`
    );
    error.status = response.status;
    throw error;
  }

  const contentType = String(response.headers.get("content-type") || "");
  if (!contentType.includes("text/event-stream")) {
    const text = await response.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    const reply = extractContent(data?.choices?.[0]?.message?.content).trim();
    if (!reply) throw new Error("模型没有返回正文内容");
    onDelta(reply);
    return reply;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let full = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let split = buffer.indexOf("\n\n");
    while (split >= 0) {
      const eventBlock = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      for (const line of eventBlock.split(/\r?\n/)) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let data = null;
        try {
          data = JSON.parse(payload);
        } catch {
          continue;
        }
        const delta = data?.choices?.[0]?.delta?.content;
        const text = extractContent(delta);
        if (text) {
          full += text;
          onDelta(text);
        }
      }
      split = buffer.indexOf("\n\n");
    }
  }

  if (!full.trim()) {
    throw new Error("模型没有返回正文内容，请稍后重试");
  }
  return full;
}

function normalizeMessages(input) {
  if (!Array.isArray(input)) return null;
  const list = [];
  for (const item of input) {
    if (!item || (item.role !== "user" && item.role !== "assistant")) continue;
    const content = String(item.content ?? "").trim();
    if (!content) continue;
    list.push({
      role: item.role,
      content: content.slice(0, MAX_MESSAGE_CHARS)
    });
  }

  const trimmed = list.slice(-MAX_HISTORY_MESSAGES);
  while (trimmed.length && trimmed[trimmed.length - 1].role !== "user") {
    trimmed.pop();
  }
  if (!trimmed.length) return null;

  let total = trimmed.reduce((sum, item) => sum + item.content.length, 0);
  while (trimmed.length > 1 && total > MAX_PROMPT_CHARS) {
    total -= trimmed.shift().content.length;
  }
  if (trimmed[trimmed.length - 1].role !== "user") return null;
  return trimmed;
}

function normalizePage(page) {
  return String(page || "")
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 40);
}

/** 前端可以显式带上来当前打开的股票（代码 / 名称 / 市场号） */
function normalizeStockInput(input) {
  if (!input || typeof input !== "object") return null;
  const code = cleanText(input.code, 12);
  const name = cleanText(input.name, 30);
  if (!code && !name) return null;
  const market = Number(input.market);
  return {
    code,
    name,
    market: Number.isFinite(market) ? market : null
  };
}

/** 前端可以显式带上来当前打开的基金（6 位代码 / 名称） */
function normalizeFundInput(input) {
  if (!input || typeof input !== "object") return null;
  const code = cleanText(input.code, 12);
  const name = cleanText(input.name, 40);
  if (!code && !name) return null;
  return { code, name };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];

    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        settled = true;
        reject(new Error("请求内容过长"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on("end", () => {
      if (settled) return;
      settled = true;
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch {
        reject(new Error("请求内容不是合法 JSON"));
      }
    });

    req.on("error", (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });
  });
}

/**
 * Vercel 等平台可能已经把请求体解析到 req.body。
 * 这里兼容“已解析对象 / JSON 字符串 / Buffer”三种情况；未提供时再读流。
 */
function bodyOverrideToObject(bodyOverride) {
  if (bodyOverride === undefined) return undefined;
  let value = bodyOverride;
  if (Buffer.isBuffer(value)) {
    value = value.toString("utf8");
  }
  if (typeof value === "string") {
    if (!value.trim()) return {};
    try {
      return JSON.parse(value);
    } catch {
      throw new Error("请求内容不是合法 JSON");
    }
  }
  return value;
}

function allowRequest(req) {
  const ip = req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  let bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.start >= 60 * 1000) {
    bucket = { start: now, count: 0 };
    rateBuckets.set(ip, bucket);
  }
  bucket.count += 1;

  if (rateBuckets.size > 500) {
    for (const [key, item] of rateBuckets) {
      if (now - item.start >= 60 * 1000) rateBuckets.delete(key);
    }
  }

  return bucket.count <= RATE_LIMIT_PER_MINUTE;
}

function safeErrorMessage(error) {
  if (error?.status === 401 || error?.status === 403) {
    return "模型鉴权失败，请检查 AI_CHAT_API_KEY 是否正确";
  }
  if (error?.status === 429) {
    return "模型调用频率受限，请稍后再试";
  }

  const raw = String(error?.message || "").replace(/\s+/g, " ").trim();
  if (!raw) return "AI 服务暂时不可用，请稍后重试";
  if (/未配置|请求内容|对话内容|请求过于频繁/.test(raw)) return raw;
  return `AI 服务暂时不可用：${raw.slice(0, 120)}`;
}

/** 供 Vite / 静态服务共用的中间件处理函数 */
export async function handleAiChatRequest(req, res, bodyOverride) {
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "仅支持 POST" });
    return;
  }

  const contentType = String(req.headers["content-type"] || "").toLowerCase();
  if (!contentType.includes("application/json")) {
    sendJson(res, 415, { error: "请求需要 application/json" });
    return;
  }

  if (!allowRequest(req)) {
    sendJson(res, 429, { error: "请求过于频繁，请稍后再试" });
    return;
  }

  if (!API_KEY) {
    sendJson(res, 503, { error: MISSING_KEY_MESSAGE });
    return;
  }

  try {
    let body = bodyOverrideToObject(bodyOverride);
    if (body === undefined) {
      body = await readJsonBody(req);
    }

    const messages = normalizeMessages(body?.messages);
    if (!messages) {
      sendJson(res, 400, { error: "对话内容无效" });
      return;
    }

    const page = normalizePage(body?.page);
    const lastUserText =
      [...messages].reverse().find((item) => item.role === "user")?.content ||
      "";
    const stockInput = normalizeStockInput(body?.stock);
    const fundInput = normalizeFundInput(body?.fund);
    const watchlist = normalizeWatchlist(body?.watchlist);

    // 1) 取真实行情 / 净值（失败也不阻断对话，由模型如实说明）
    const dataContext = await resolveDataContext({
      stockInput,
      fundInput,
      text: lastUserText
    });

    // 2) 关键词路由 → 选 Agent → 拼系统提示词（含交易时段与数据新鲜度）
    const clockBlock = buildMarketClockBlock({
      page,
      market: stockInput?.market ?? null,
      text: lastUserText,
      lastBarDate: dataContext.lastBarDate || ""
    });
    const agentId = resolveAgentId({
      requested: body?.agent,
      text: lastUserText,
      page,
      // 已经定位到具体个股 / 基金时，说明用户在问这只标的，而不是在做自选组合分析
      hasAssetContext: !!(stockInput || fundInput || dataContext.marketData)
    });
    const systemPrompt = buildSystemPrompt({
      agentId,
      page,
      text: lastUserText,
      watchlist,
      dataBlock: dataContext.block,
      clockBlock
    });

    // 3) 调模型
    if (body?.stream === true) {
      startSse(res);
      sendSse(res, "meta", {
        model: MODEL_INFO,
        agent: agentId || DEFAULT_AGENT_ID,
        agentLabel: agentLabel(agentId),
        marketData: dataContext.marketData
      });
      try {
        await generateReplyStream(systemPrompt, messages, (text) => {
          sendSse(res, "delta", { text });
        });
        sendSse(res, "done", {});
      } catch (error) {
        sendSse(res, "error", { error: safeErrorMessage(error) });
      } finally {
        res.end();
      }
      return;
    }

    const reply = await generateReply(systemPrompt, messages);
    sendJson(res, 200, {
      reply,
      model: MODEL_INFO,
      agent: agentId || DEFAULT_AGENT_ID,
      agentLabel: agentLabel(agentId),
      marketData: dataContext.marketData
    });
  } catch (error) {
    const message = safeErrorMessage(error);
    console.error("[ai-chat]", message);

    if (error?.name === "TimeoutError") {
      sendJson(res, 504, { error: "AI 响应超时，请稍后重试" });
      return;
    }
    if (/未配置/.test(message)) {
      sendJson(res, 503, { error: message });
      return;
    }
    if (/请求内容|对话内容/.test(message)) {
      sendJson(res, 400, { error: message });
      return;
    }
    sendJson(res, 502, { error: message });
  }
}

/** 返回当前使用的模型信息，供页面展示 */
export async function handleAiModelRequest(req, res) {
  if (req.method !== "GET") {
    sendJson(res, 405, { error: "仅支持 GET" });
    return;
  }
  sendJson(res, 200, {
    model: MODEL_INFO,
    configured: !!API_KEY
  });
}