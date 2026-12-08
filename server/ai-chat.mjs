/**
 * AI 投研助手后端 · 直连 OpenAI 兼容的大模型接口
 *
 * 不依赖任何外部 AI 客户端服务，直接调用 OpenAI 兼容的大模型接口。
 * 模型地址、密钥、模型名从环境变量或本地
 * server/ai-chat.config.local.json 读取（该文件已被 .gitignore 忽略）。
 * 首次配置可复制 server/ai-chat.config.example.json 为本地配置文件并填写 apiKey。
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
import { CHOKEPOINT_PROMPT } from "./skills/chokepoint.mjs";
import { buildFinanceMethodsPrompt } from "./skills/finance-methods.mjs";
import { getStockTrendContext, needsMarketData } from "./market-data.mjs";
import {
  getFundTrendContext,
  looksLikeFundCode,
  needsFundData
} from "./fund-data.mjs";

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

const AGENT_GENERAL = "general";
const AGENT_WATCHLIST = "watchlist";
const AGENT_CHOKEPOINT = "chokepoint";
const AGENT_IDS = new Set([
  AGENT_GENERAL,
  AGENT_WATCHLIST,
  AGENT_CHOKEPOINT
]);
const MAX_WATCH_ITEMS = 50;

const GENERAL_PROMPT = [
  "你是「西方财富 · 行情工作台」内置的 AI 投研助手，服务对象是关注全球行情的普通投资者。",
  "回答要求：",
  "1. 用简体中文回答，先给结论，再用「·」列出 2-4 条依据或操作思路。",
  "2. 回答控制在 500 字以内，直接输出纯文本；不要使用 Markdown 标题、表格、代码块、链接或 1./2./3. 编号列表，统一用「·」列点。",
  "3. 结合用户当前所在页面作答。不知道实时行情或数据时明确说明，禁止编造具体点位、涨跌幅、净值等实时数据。",
  "4. 不承诺收益，不给出个股或基金的买卖指令，不做绝对化判断。",
  "5. 用户问与投资无关的问题时，简短回答并引导回行情、基金和资产配置。",
  "6. 如果没有附带本地自选数据，不要声称能看到用户的自选或持仓；如果附带了，可以结合数据分析，但不得编造未提供的数据。"
].join("\n");

const WATCHLIST_PROMPT = [
  "你是「西方财富 · 行情工作台」的自选分析 Agent。用户会把本机保存的自选股和自选基金数据交给你分析。",
  "分析要求：",
  "1. 先给总体结论，再从市场 / 资产分布、集中度、结构分化、风险点四个角度用「·」列点说明。",
  "2. 股票分析：按市场（A股 / 美股 / 港股 / 日股 / 韩股）统计分布，结合名称与标签判断行业 / 风格集中度；没有持仓金额时不要虚构权重，只能用数量与涨跌描述。",
  "3. 基金分析：结合基金名称、代码、净值和日涨跌幅推断大致类型；无法确认类型时明确说明。指出股票与基金可能的重叠方向，但不要编造持仓。",
  "4. 给出 2-5 条可执行的观察或整理建议，例如降低集中度、补充防御资产、建立复盘清单，不直接给出买卖指令。",
  "5. 只使用提供的自选数据与公开常识；行情、涨跌幅、净值缺失时明确说明，禁止编造价格、净值、行业或持仓数据。",
  "6. 回答控制在 500 字以内，纯文本；不要使用 Markdown 标题、表格、代码块、链接或 1./2./3. 编号列表，统一用「·」列点。",
  "7. 如果自选数据为空，提示用户先到「自选个股 / 自选基金」添加标的。"
].join("\n");

const MODEL_INFO = {
  providerID: PROVIDER_ID,
  modelID: MODEL,
  name: MODEL_NAME
};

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
      .map((item) =>
        typeof item === "string" ? item : item?.text || ""
      )
      .join("");
  }
  return "";
}

function cleanText(value, maxLength) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function formatNumber(value, digits = 2) {
  if (value === null || value === undefined) return "暂缺";
  return String(Number(Number(value).toFixed(digits)));
}

function formatPercent(value) {
  if (value === null || value === undefined) return "暂缺";
  return `${value > 0 ? "+" : ""}${formatNumber(value, 2)}%`;
}

function normalizeAgent(value) {
  const id = cleanText(value, 20);
  return AGENT_IDS.has(id) ? id : AGENT_GENERAL;
}

function normalizeStockItem(item) {
  if (!item || typeof item !== "object") return null;
  const code = cleanText(item.code, 20);
  if (!code) return null;
  return {
    code,
    name: cleanText(item.name, 60) || code,
    market: cleanText(item.market, 12) || "未知",
    price: numberOrNull(item.price),
    changePercent: numberOrNull(item.changePercent),
    tag: cleanText(item.tag, 20),
    watchedAt: cleanText(item.watchedAt, 40)
  };
}

function normalizeFundItem(item) {
  if (!item || typeof item !== "object") return null;
  const code = cleanText(item.code, 20);
  if (!code) return null;
  return {
    code,
    name: cleanText(item.name, 60) || code,
    nav: numberOrNull(item.nav),
    dayChangePercent: numberOrNull(item.dayChangePercent),
    date: cleanText(item.date, 20),
    watchedAt: cleanText(item.watchedAt, 40)
  };
}

function normalizeWatchlist(input) {
  if (!input || typeof input !== "object") return null;
  return {
    updatedAt: cleanText(input.updatedAt, 40),
    truncated: input.truncated === true,
    stocks: Array.isArray(input.stocks)
      ? input.stocks.slice(0, MAX_WATCH_ITEMS).map(normalizeStockItem).filter(Boolean)
      : [],
    funds: Array.isArray(input.funds)
      ? input.funds.slice(0, MAX_WATCH_ITEMS).map(normalizeFundItem).filter(Boolean)
      : []
  };
}

function formatWatchlist(watchlist) {
  if (!watchlist) {
    return "【本地自选数据】用户未提供。若用户要求分析自选，请提示需要先在页面加载本地自选数据。";
  }

  const stocks = watchlist.stocks || [];
  const funds = watchlist.funds || [];
  if (!stocks.length && !funds.length) {
    return "【本地自选数据】当前为空。请提示用户先到「自选个股 / 自选基金」添加标的，再进行分析。";
  }

  const lines = [
    "【本地自选数据】",
    `数据更新时间：${watchlist.updatedAt || "未知"}`
  ];

  if (stocks.length) {
    const marketCounts = new Map();
    stocks.forEach((item) => {
      marketCounts.set(item.market, (marketCounts.get(item.market) || 0) + 1);
    });
    const marketText = [...marketCounts]
      .map(([market, count]) => `${market} ${count} 只`)
      .join("、");
    lines.push(`自选股共 ${stocks.length} 只${marketText ? `（${marketText}）` : ""}：`);
    stocks.forEach((item) => {
      const tag = item.tag ? `，标签：${item.tag}` : "";
      const watched = item.watchedAt
        ? `，加入时间：${item.watchedAt.slice(0, 10)}`
        : "";
      lines.push(
        `· [${item.market}] ${item.name}（${item.code}）：价格 ${formatNumber(item.price)}，涨跌幅 ${formatPercent(item.changePercent)}${tag}${watched}`
      );
    });
  }

  if (funds.length) {
    lines.push(`自选基金共 ${funds.length} 只：`);
    funds.forEach((item) => {
      const date = item.date ? `，净值日期 ${item.date.slice(0, 10)}` : "";
      lines.push(
        `· ${item.name}（${item.code}）：净值 ${formatNumber(item.nav, 4)}，日涨跌幅 ${formatPercent(item.dayChangePercent)}${date}`
      );
    });
  }

  if (watchlist.truncated) {
    lines.push("说明：自选数量较多，以上仅展示前 50 只。");
  }
  lines.push(
    "说明：以上价格、涨跌幅和净值来自用户浏览器页面拉取的行情快照，可能延迟或缺失；用户未提供的行业、仓位和持仓金额一律不得虚构。"
  );
  return lines.join("\n");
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

async function generateReply(messages, page, agent, watchlist, marketBlock) {
  const agentPrompt =
    agent === AGENT_CHOKEPOINT
      ? CHOKEPOINT_PROMPT
      : agent === AGENT_WATCHLIST
        ? WATCHLIST_PROMPT
        : GENERAL_PROMPT;
  const promptParts = [agentPrompt, `当前页面：${page || "未指定"}`];
  if (marketBlock) promptParts.push(marketBlock);
  if (agent === AGENT_GENERAL) {
    const methodPrompt = buildFinanceMethodsPrompt(
      messages[messages.length - 1]?.content
    );
    if (methodPrompt) promptParts.push(methodPrompt);
  }
  if (agent === AGENT_WATCHLIST) {
    promptParts.push(formatWatchlist(watchlist));
  } else if (agent === AGENT_GENERAL && watchlist) {
    promptParts.push(
      `用户这次问题涉及自选 / 持仓，以下是本地自选数据，回答时请结合：\n${formatWatchlist(watchlist)}`
    );
  }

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
          {
            role: "system",
            content: promptParts.join("\n\n")
          },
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

function logMarketError(kind, error) {
  console.error(
    `[ai-chat] ${kind}拉取失败:`,
    String(error?.message || error).replace(/\s+/g, " ").slice(0, 120)
  );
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

const MISSING_KEY_MESSAGE =
  "未配置 AI 模型密钥，请在 server/ai-chat.config.local.json 中填写 apiKey，或设置 AI_CHAT_API_KEY 环境变量";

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

    const agent = normalizeAgent(body?.agent);
    const watchlist = normalizeWatchlist(body?.watchlist);
    const stockInput = normalizeStockInput(body?.stock);
    const fundInput = normalizeFundInput(body?.fund);
    const lastUserText =
      [...messages].reverse().find((item) => item.role === "user")?.content ||
      "";

    let dataBlock = null;
    let payloadMarketData = null;

    const runFund = async () => {
      try {
        const ctx = await getFundTrendContext({
          fund: fundInput,
          text: lastUserText
        });
        if (!ctx) return false;
        dataBlock = ctx.block;
        payloadMarketData = {
          kind: "fund",
          code: ctx.fund.code,
          name: ctx.fund.name,
          days: ctx.summary.days,
          sparse: ctx.sparse === true,
          from: ctx.summary.from,
          to: ctx.summary.to,
          changePct: ctx.summary.changePct,
          source: "基金净值"
        };
        return true;
      } catch (error) {
        logMarketError("基金净值", error);
        return false;
      }
    };

    const runStock = async () => {
      try {
        const ctx = await getStockTrendContext({
          stock: stockInput,
          text: lastUserText
        });
        if (!ctx) return false;
        dataBlock = ctx.block;
        payloadMarketData = {
          kind: "stock",
          code: ctx.stock.code,
          name: ctx.stock.name,
          market: ctx.stock.market,
          days: ctx.summary.days,
          from: ctx.summary.from,
          to: ctx.summary.to,
          changePct: ctx.summary.changePct,
          source: ctx.source
        };
        return true;
      } catch (error) {
        logMarketError("个股行情", error);
        return false;
      }
    };

    // 基金关键词优先走净值；否则先按个股处理，再回退到基金（例如只给 6 位代码）
    const fundFirst =
      !!fundInput ||
      needsFundData(lastUserText) ||
      looksLikeFundCode(lastUserText);
    if (fundFirst) await runFund();
    if (!dataBlock) await runStock();
    if (!dataBlock && !fundFirst) await runFund();

    if (
      !dataBlock &&
      (stockInput || fundInput) &&
      (needsMarketData(lastUserText) || needsFundData(lastUserText))
    ) {
      const explicitFund = !!fundInput;
      const label = explicitFund
        ? `${fundInput.name || fundInput.code}（${fundInput.code}）的净值`
        : `${stockInput.name || stockInput.code}（${stockInput.code}）的日 K`;
      dataBlock = `【行情数据】服务端尝试拉取 ${label} 失败，本轮没有真实行情可用。请明确告诉用户“这次没取到数据”，不要凭印象编造价格、净值、涨跌和均线。`;
    }

    const reply = await generateReply(
      messages,
      normalizePage(body?.page),
      agent,
      watchlist,
      dataBlock
    );
    sendJson(res, 200, {
      reply,
      model: MODEL_INFO,
      agent,
      marketData: payloadMarketData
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