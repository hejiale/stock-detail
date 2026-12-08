/** 服务端通用文本工具 */
export function cleanText(value, maxLength = 200) {
  return String(value ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

export function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

export function formatNumber(value, digits = 2) {
  if (value === null || value === undefined) return "暂缺";
  return String(Number(Number(value).toFixed(digits)));
}

export function formatPercent(value) {
  if (value === null || value === undefined) return "暂缺";
  return `${value > 0 ? "+" : ""}${formatNumber(value, 2)}%`;
}