import { handleFundHoldingsRequest } from "../server/fund-holdings.mjs";

export default async function handler(req, res) {
  const url = new URL(
    req.url || "/",
    `http://${req.headers.host || "localhost"}`
  );
  await handleFundHoldingsRequest(url, res);
}