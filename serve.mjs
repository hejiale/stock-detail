/**
 * 本地静态页服务
 * 用法：
 *   npm run build    # 生成 dist/
 *   node serve.mjs   # 若有 dist/index.html 则直接服务构建产物
 * 然后打开 http://127.0.0.1:8787/
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { handleFundHoldingsRequest } from "./server/fund-holdings.mjs";
import { handleMarketProxyRequest } from "./server/market-proxy.mjs";
import { handleAiChatRequest, handleAiModelRequest } from "./server/ai-chat.mjs";
import { handleExtraRequest } from "./server/extra-data.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 8787;
const DIST_ROOT = path.join(__dirname, "dist");
const ROOT = fs.existsSync(path.join(DIST_ROOT, "index.html"))
  ? DIST_ROOT
  : __dirname;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webp": "image/webp",
  ".woff2": "font/woff2"
};

function send(res, status, body, headers = {}) {
  const payload =
    typeof body === "string" || Buffer.isBuffer(body)
      ? body
      : JSON.stringify(body);
  res.writeHead(status, {
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
    ...headers
  });
  res.end(payload);
}

function safeJoin(root, reqPath) {
  const decoded = decodeURIComponent((reqPath || "/").split("?")[0]);
  const rel = decoded === "/" ? "/index.html" : decoded;
  const full = path.normalize(path.join(root, rel));
  if (!full.startsWith(root)) return null;
  return full;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);

    if (req.method === "OPTIONS") {
      // AI 接口只给同源页面使用，不返回跨域许可，避免其他网页消耗本机模型额度
      if (url.pathname.startsWith("/api/ai/")) {
        res.writeHead(204);
        res.end();
        return;
      }
      send(res, 204, "", {
        "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type"
      });
      return;
    }

    if (url.pathname === "/api/fund-holdings") {
      await handleFundHoldingsRequest(url, res);
      return;
    }

    if (url.pathname === "/api/market-proxy") {
      await handleMarketProxyRequest(url, res);
      return;
    }

    if (url.pathname === "/api/extra") {
      await handleExtraRequest(url, res);
      return;
    }
    if (url.pathname === "/api/ai/chat") {
      await handleAiChatRequest(req, res);
      return;
    }

    if (url.pathname === "/api/ai/model") {
      await handleAiModelRequest(req, res);
      return;
    }

    const filePath = safeJoin(ROOT, url.pathname);
    if (!filePath || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      send(res, 404, "Not Found", { "Content-Type": "text/plain; charset=utf-8" });
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    send(res, 200, fs.readFileSync(filePath), {
      "Content-Type": MIME[ext] || "application/octet-stream"
    });
  } catch (err) {
    send(res, 500, { error: String(err && err.message ? err.message : err) }, {
      "Content-Type": "application/json; charset=utf-8"
    });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Serving ${ROOT}`);
  if (ROOT === __dirname) {
    console.log("提示：尚未检测到 dist/，当前服务的是源码目录，请先执行 npm run build");
  }
  console.log(`Local  http://127.0.0.1:${PORT}/`);
  console.log(`LAN    http://<本机局域网IP>:${PORT}/  （手机需连同一 WiFi）`);
});