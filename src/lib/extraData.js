/** 前端访问扩展数据代理 */

const cache = new Map();
const inflight = new Map();

export async function fetchExtra(type, params = {}, { force = false } = {}) {
  const search = new URLSearchParams({ type, ...params });
  const key = search.toString();
  if (!force && cache.has(key)) return cache.get(key);
  if (inflight.has(key)) return inflight.get(key);

  const task = fetch(`/api/extra?${key}`)
    .then(async (response) => {
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(data?.error || `数据服务返回 ${response.status}`);
      }
      cache.set(key, data);
      return data;
    })
    .finally(() => {
      inflight.delete(key);
    });
  inflight.set(key, task);
  return task;
}

export function clearExtraCache() {
  cache.clear();
}
