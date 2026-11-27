// PostgreSQL（CloudBase HTTP 网关 / PostgREST）版 KV 适配器。
// 接口与 core/store.js 的 MemoryKv 对齐：get / put / delete（put 支持 ttl 秒）。
// 用于云函数无状态环境：把验证码、会话、收藏、足迹落到数据库，避免实例漂移丢数据。
const DEFAULT_TABLE = 'kv';

export function createPgKv({ url, key, table = DEFAULT_TABLE, fetchImpl = fetch, timeoutMs = 8000 }) {
  if (!url || !key) return null;
  const endpoint = `${String(url).replace(/\/+$/, '')}/${table}`;
  const baseHeaders = { authorization: `Bearer ${key}`, accept: 'application/json' };

  async function req(path, init = {}) {
    const res = await fetchImpl(`${endpoint}${path}`, {
      ...init,
      headers: { ...baseHeaders, ...(init.headers || {}) },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`pg-rest ${res.status}`);
    const text = await res.text();
    if (!text) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  const kv = {
    kind: 'pg-rest',
    async get(k) {
      const rows = await req(`?select=v,exp&k=eq.${encodeURIComponent(k)}&limit=1`);
      if (!Array.isArray(rows) || !rows.length) return null;
      const row = rows[0];
      if (row.exp && Number(row.exp) <= Date.now()) {
        await kv.delete(k).catch(() => {});
        return null;
      }
      return row.v == null ? null : String(row.v);
    },
    async put(k, v, opts = {}) {
      // core/store.js 的 WorkersKv 会把 ttl 改写成 expirationTtl，两种都要认
      const ttl = opts.ttl ?? opts.expirationTtl;
      const exp = ttl ? Date.now() + Number(ttl) * 1000 : 0;
      await req('', {
        method: 'POST',
        headers: { 'content-type': 'application/json', prefer: 'resolution=merge-duplicates,return=minimal' },
        body: JSON.stringify([{ k, v: String(v), exp }]),
      });
    },
    async delete(k) {
      await req(`?k=eq.${encodeURIComponent(k)}`, { method: 'DELETE' });
    },
  };
  return kv;
}
