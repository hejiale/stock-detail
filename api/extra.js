import { handleExtraRequest } from "../server/extra-data.mjs";

export default async function handler(req, res) {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  await handleExtraRequest(url, res);
}
