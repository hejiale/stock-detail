import { handleAiModelRequest } from "../../server/ai-chat.mjs";

export default async function handler(req, res) {
  await handleAiModelRequest(req, res);
}