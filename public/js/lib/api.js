// 前端呼叫自家後端（不含任何金鑰）。
// CloudBase 部署：靜態資源在靜態托管，API 在雲函數，且路徑帶混淆段，
// 由 index.html 注入 window.__WM_API_BASE__（例：https://xxx.service.tcloudbase.com/api/xxxxxxxx）。
const API_BASE =
  typeof window !== 'undefined' && window.__WM_API_BASE__
    ? String(window.__WM_API_BASE__).replace(/\/+$/, '')
    : '';

export class ApiError extends Error {
  constructor(message, status, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// ── 存取憑證：首次請求前向 /enroll 換一枚 HMAC token（30 天有效），之後帶在 header ──
const TOKEN_KEY = 'wm_token';
let memToken = '';
try {
  memToken = localStorage.getItem(TOKEN_KEY) || '';
} catch {
  /* 隱私模式可能禁用 localStorage */
}
let enrollPromise = null;

async function enrollToken() {
  if (!API_BASE) return ''; // 同源部署（本機 node）不需要憑證
  if (memToken) return memToken;
  if (!enrollPromise) {
    enrollPromise = fetch(`${API_BASE}/enroll`, { method: 'POST', headers: { accept: 'application/json' } })
      .then(async (r) => {
        if (!r.ok) return '';
        const b = await r.json().catch(() => null);
        const t = b && b.token ? String(b.token) : '';
        if (t) {
          memToken = t;
          try {
            localStorage.setItem(TOKEN_KEY, t);
          } catch {
            /* ignore */
          }
        }
        return t;
      })
      .catch(() => '')
      .finally(() => {
        enrollPromise = null;
      });
  }
  return enrollPromise;
}

function withToken(token, base) {
  return token ? { ...base, 'x-wm-token': token } : base;
}

async function dropToken() {
  memToken = '';
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

async function get(path, params, { signal } = {}) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, v);
  const url = `${API_BASE}${path}?${q}`;
  let token = await enrollToken();
  let res;
  try {
    res = await fetch(url, { signal, credentials: 'include', headers: withToken(token, { accept: 'application/json' }) });
    if (res.status === 401) {
      await dropToken();
      token = await enrollToken();
      res = await fetch(url, { signal, credentials: 'include', headers: withToken(token, { accept: 'application/json' }) });
    }
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError('網路連線失敗，請檢查網路', 0, 'network');
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) throw new ApiError(body?.error?.message || `伺服器錯誤（${res.status}）`, res.status, body?.error?.code);
  return body;
}

async function send(method, path, body) {
  const url = `${API_BASE}${path}`;
  const base = { accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) };
  let token = await enrollToken();
  let res;
  try {
    res = await fetch(url, {
      method,
      credentials: 'include',
      headers: withToken(token, base),
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) {
      await dropToken();
      token = await enrollToken();
      res = await fetch(url, {
        method,
        credentials: 'include',
        headers: withToken(token, base),
        body: body ? JSON.stringify(body) : undefined,
      });
    }
  } catch {
    throw new ApiError('網路連線失敗，請檢查網路', 0, 'network');
  }
  let json = null;
  try {
    json = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) {
    const e = new ApiError(json?.error?.message || `伺服器錯誤（${res.status}）`, res.status, json?.error?.code);
    e.retryAfter = Number(res.headers.get('retry-after')) || 0;
    throw e;
  }
  return json;
}

const ll = (p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`;

export const api = {
  search: (q, center, opts = {}) => {
    const { area, radius, ...rest } = opts;
    return get('/search', { q, location: center ? ll(center) : undefined, area: area ? 1 : undefined, radius: area ? Math.round(radius) : undefined }, rest);
  },
  place: (id, opts) => get('/place', { id }, opts),
  geocode: (address, opts) => get('/geocode', { address }, opts),
  config: (opts) => get('/config', {}, opts),
  regeo: (p, radius, opts) => get('/regeo', { location: ll(p), radius }, opts),
  environment: (lat, lng, signal) => get('/environment', { lat, lng }, { signal }),
  weather: (lat, lng, opts) => get('/weather', { lat, lng }, opts),
  railLines: (opts) => get('/rail-lines', {}, opts),
  nearby: ({ kind, center, radius }, opts) => get('/nearby', { kind, location: ll(center), radius }, opts),
  authMe: () => get('/auth/me', {}),
  requestCode: (email) => send('POST', '/auth/request-code', { email }),
  verifyCode: (email, code) => send('POST', '/auth/verify', { email, code }),
  logout: () => send('POST', '/auth/logout', {}),
  favorites: () => get('/favorites', {}),
  syncFavorites: (items) => send('POST', '/favorites/sync', { items }),
  footprint: () => get('/footprint', {}),
  footprintAdd: (points) => send('POST', '/footprint', { points }),
  footprintClear: () => send('DELETE', '/footprint'),
  route: ({ start, dest, via = [], strategy, mode = 'driving', avoidHighway, avoidToll, depart }, opts) =>
    get(
      '/route',
      {
        origin: ll(start),
        destination: ll(dest),
        waypoints: via.length ? via.map(ll).join(';') : undefined,
        mode,
        strategy,
        avoid_highway: avoidHighway ? 1 : undefined,
        avoid_toll: avoidToll ? 1 : undefined,
        depart: depart || undefined,
        origin_id: start.poiId,
        destination_id: dest.poiId,
      },
      opts,
    ),
};
