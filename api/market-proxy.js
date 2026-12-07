import { handleMarketProxyRequest } from "../server/market-proxy.mjs";

export default async function handler(req, res) {
  const url = new URL(
    req.url || "/",
    `http://${req.headers.host || "localhost"}`
  );
  await handleMarketProxyRequest(url, res);
}