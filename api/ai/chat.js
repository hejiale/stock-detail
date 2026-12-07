import { handleAiChatRequest } from "../../server/ai-chat.mjs";

export default async function handler(req, res) {
  // Vercel Node Function 可能已经把 JSON body 解析到 req.body；
  // 本地 Vite / serve.mjs 没有该字段时，handler 会回退到读取请求流。
  await handleAiChatRequest(req, res, req.body);
}