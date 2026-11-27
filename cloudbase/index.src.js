// CloudBase 云函数入口（适配层）
// 复用 core/handlers.js 的 handleApiRequest：把云函数 event 转成标准 Request，
// 再把 Response 转回云函数返回值。
//
// 加固要点（限额数值保持不变，只补漏洞、加门槛）：
//   1. 路径混淆：只接受 /api/<API_SEGMENT>/… ，其余路径一律 404（含旧路径 /api/config）
//   2. 设备令牌：POST /api/<SEG>/enroll 换取 HMAC token；REQUIRE_TOKEN=1 时强制携带
//   3. UA 门槛 + 来源白名单（在查缓存之前，防止缓存绕过）
//   4. 结果缓存（key 含 Origin）、全站 / 单 IP 日上限、方法白名单、body 大小上限
import { createHmac, timingSafeEqual, webcrypto } from 'node:crypto';
import { handleApiRequest } from '../core/handlers.js';
import { createDefaultLimiter } from '../core/ratelimit.js';
import { createMemoryKv } from '../core/store.js';
import { createPgKv } from './pg-kv.js';

// Node 18 运行时没有全局 crypto（core/crypto.js 依赖 crypto.subtle / getRandomValues）
if (!globalThis.crypto) globalThis.crypto = webcrypto;
if (typeof globalThis.btoa !== 'function') {
  globalThis.btoa = (s) => Buffer.from(s, 'binary').toString('base64');
}

const ENV_NAMES = [
  'AMAP_KEY', 'ALLOWED_ORIGINS', 'AUTH_SECRET', 'MAIL_PROVIDER', 'MAIL_FROM', 'MAIL_FROM_NAME', 'MAIL_DAILY_LIMIT',
  'BREVO_API_KEY', 'RESEND_API_KEY', 'TIANDITU_TK', 'AMAP_JS_KEY', 'AMAP_JS_SECURITY_CODE',
  'MAPBOX_TOKEN', 'GOOGLE_MAPS_TILE_KEY', 'SERVICE_HOST',
];

const env = Object.fromEntries(ENV_NAMES.filter((k) => process.env[k]).map((k) => [k, process.env[k]]));
const rateLimiter = createDefaultLimiter(process.env);

// 持久化 KV：CloudBase PostgreSQL（HTTP 网关 / PostgREST）。
// 云函数实例之间不共享内存，不接数据库会导致验证码/会话/收藏随机丢失。
// 数据库异常时降级到内存，避免整站 500。
(function attachKv() {
  const pg = createPgKv({ url: process.env.PG_REST_URL, key: process.env.PG_API_KEY });
  if (!pg) return;
  const mem = createMemoryKv();
  env.WM_KV = {
    kind: 'pg-rest+fallback',
    async get(k) {
      try {
        return await pg.get(k);
      } catch {
        return mem.get(k);
      }
    },
    async put(k, v, o) {
      try {
        await pg.put(k, v, o);
      } catch {
        await mem.put(k, v, o);
      }
    },
    async delete(k) {
      try {
        await pg.delete(k);
      } catch {
        await mem.delete(k);
      }
    },
  };
})();

const SEG = (process.env.API_SEGMENT || '').trim().replace(/^\/+|\/+$/g, '');
const SECRET = (process.env.API_SECRET || '').trim();
const REQUIRE_TOKEN = process.env.REQUIRE_TOKEN === '1';
const MAX_BODY = 512 * 1024;
const PREFIX = SEG ? `/api/${SEG}` : '/api';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,OPTIONS',
  'access-control-allow-headers': 'content-type,accept,origin,x-requested-with,x-wm-token',
  'access-control-expose-headers': 'retry-after,x-wm-cache',
  'access-control-max-age': '86400',
  vary: 'origin',
};

const TEXTUAL = /^(text\/|application\/(json|javascript|xml|x-javascript)|image\/svg)/i;

// reply / jsonReply 定义在 main 内，以便按请求 Origin 反射 CORS

// ── 客户端门槛 ────────────────────────────────────────────────
function uaAllowed(ua) {
  if (!ua) return false;
  if (/WorldMapAndroid/i.test(ua)) return true;
  return /^(Mozilla\/5\.0|Mozilla\/4\.0)/i.test(ua) && /(Chrome|Safari|Firefox|Edg\/|Mobile|WebView)/i.test(ua);
}

function originAllowed(headers) {
  const list = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!list.length) return true;
  const origin = headers.get('origin');
  if (origin) return list.includes(origin);
  const ref = headers.get('referer');
  if (!ref) return false;
  try {
    return list.includes(new URL(ref).origin);
  } catch {
    return false;
  }
}

// ── 设备令牌（HMAC，30 天窗口）────────────────────────────────
function bucketOf(now = Date.now()) {
  return Math.floor(now / (30 * 24 * 3600 * 1000));
}
function signToken(ua, bucket) {
  if (!SECRET) return '';
  return createHmac('sha256', SECRET).update(`${ua}|${bucket}`).digest('hex').slice(0, 32);
}
function tokenValid(token, ua) {
  if (!SECRET || !token) return false;
  const b = bucketOf();
  for (const bucket of [b, b - 1]) {
    const want = signToken(ua, bucket);
    if (want.length === token.length && timingSafeEqual(Buffer.from(want), Buffer.from(token))) return true;
  }
  return false;
}

// ── 路径映射 ──────────────────────────────────────────────────
// 网关可能保留也可能剥离 /api 前缀，两种都要认：
//   /api/<SEG>/x  →  /api/x
//   /<SEG>/x      →  /api/x
//   …/<SEG>/_AMapService/x  →  /_AMapService/x
function mapPath(pathname) {
  if (!SEG) {
    // 未启用混淆（本机调试）：沿用原始 /api、/_AMapService
    if (pathname.startsWith('/api/')) return { internal: pathname };
    if (pathname.startsWith('/_AMapService/')) return { internal: pathname };
    return null;
  }
  for (const pre of [`/api/${SEG}`, `/${SEG}`]) {
    if (pathname === pre || pathname.startsWith(pre + '/')) {
      const rest = pathname.slice(pre.length) || '/';
      if (rest.startsWith('/_AMapService/')) return { internal: rest };
      return { internal: '/api' + rest };
    }
  }
  return null; // 不在混淆路径下一律 404，不暴露真实路由
}

// ── 缓存 ──────────────────────────────────────────────────────
const CACHE_TTL_MS = Math.max(0, Number(process.env.CACHE_TTL_SEC ?? 180) * 1000);
const CACHE_MAX = 300;
const cache = new Map();
function cacheGet(key) {
  if (!CACHE_TTL_MS) return null;
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(key);
    return null;
  }
  return hit;
}
function cacheSet(key, value) {
  if (!CACHE_TTL_MS) return;
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
  cache.set(key, { ...value, at: Date.now() });
}

// ── 日上限（数值沿用 DAILY_LIMIT / IP_DAILY_LIMIT，未改动）────
const DAILY_LIMIT = Number(process.env.DAILY_LIMIT ?? 1500);
const IP_DAILY_LIMIT = Number(process.env.IP_DAILY_LIMIT ?? 300);
let dayStamp = '';
let dayUsed = 0;
const ipDay = new Map();
function beijingDay() {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
}
function takeDailyQuota(ip) {
  const d = beijingDay();
  if (d !== dayStamp) {
    dayStamp = d;
    dayUsed = 0;
    ipDay.clear();
  }
  if (IP_DAILY_LIMIT > 0) {
    const rec = ipDay.get(ip);
    const n = rec && rec.d === d ? rec.n : 0;
    if (n >= IP_DAILY_LIMIT) return 'ip';
    ipDay.set(ip, { d, n: n + 1 });
    if (ipDay.size > 2000) ipDay.delete(ipDay.keys().next().value);
  }
  if (DAILY_LIMIT > 0 && dayUsed >= DAILY_LIMIT) return 'global';
  dayUsed += 1;
  return '';
}

// ── event 解析 ────────────────────────────────────────────────
function pickRawPath(event) {
  return String(event.path || event.rawPath || (event.requestContext && (event.requestContext.path || event.requestContext.httpPath)) || '/');
}
function pickMethod(event) {
  return String(
    event.httpMethod ||
      event.method ||
      (event.requestContext && (event.requestContext.httpMethod || (event.requestContext.http && event.requestContext.http.method))) ||
      'GET',
  ).toUpperCase();
}
function pickQuery(event) {
  if (typeof event.queryString === 'string' && event.queryString) return event.queryString;
  const q = event.queryStringParameters || (event.requestContext && event.requestContext.queryStringParameters);
  if (q && typeof q === 'object') {
    const sp = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null) sp.set(k, String(v));
    return sp.toString();
  }
  return event.rawQueryString || '';
}
function pickHeaders(event) {
  const out = new Headers();
  const h = event.headers || (event.requestContext && event.requestContext.headers) || {};
  for (const [k, v] of Object.entries(h)) {
    if (v === undefined || v === null) continue;
    try {
      out.set(k, Array.isArray(v) ? v.join(',') : String(v));
    } catch {
      /* 忽略非法 header */
    }
  }
  return out;
}

export async function main(event = {}, context = {}) {
  const method = pickMethod(event);
  // 跨源 + Cookie 需要反射 Origin（不能用 *），否则浏览器拒绝带凭据的响应
  const reqOrigin = (event.headers && (event.headers.origin || event.headers.Origin)) || '';
  const corsHeaders = { ...CORS, 'access-control-allow-origin': reqOrigin || '*' };
  const reply = (statusCode, headers, body, isBase64Encoded = false) => ({
    statusCode,
    headers: { ...corsHeaders, ...headers },
    body,
    isBase64Encoded,
  });
  const jsonReply = (statusCode, obj) =>
    reply(statusCode, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, JSON.stringify(obj));
  const rawPathFull = pickRawPath(event);
  const qi = rawPathFull.indexOf('?');
  const rawPath = qi >= 0 ? rawPathFull.slice(0, qi) : rawPathFull;
  let qs = pickQuery(event);
  if (!qs && qi >= 0) qs = rawPathFull.slice(qi + 1);
  const rawHeaders = event.headers || {};
  const host = rawHeaders.host || rawHeaders.Host || 'cloudbase.local';
  const proto = rawHeaders['x-forwarded-proto'] || rawHeaders['X-Forwarded-Proto'] || 'https';

  if (method === 'OPTIONS') return reply(204, { 'content-length': '0' }, '');
  // 方法白名单（原先任何方法都会进业务逻辑）
  if (!['GET', 'HEAD', 'POST'].includes(method)) {
    return jsonReply(405, { error: { code: 'method_not_allowed', message: '不支援的請求方法' } });
  }

  const headers = pickHeaders(event);
  const remoteAddress =
    (event.requestContext && (event.requestContext.sourceIp || (event.requestContext.identity && event.requestContext.identity.sourceIp))) ||
    (headers.get('x-forwarded-for') || '').split(',')[0].trim() ||
    'unknown';
  const ua = headers.get('user-agent') || '';

  // 路径映射：不在混淆路径下一律 404（伪装成资源不存在，不暴露 /api）
  const mapped = mapPath(rawPath);
  const urlObj = (() => {
    try {
      return new URL(`${proto}://${host}${rawPath}${qs ? (qs.startsWith('?') ? qs : '?' + qs) : ''}`);
    } catch {
      return null;
    }
  })();
  if (!urlObj) return jsonReply(400, { error: { code: 'bad_request', message: '請求格式錯誤' } });

  if (!mapped) {
    return jsonReply(404, { error: { code: 'not_found', message: 'Not Found' } });
  }

  // UA 门槛
  if (!uaAllowed(ua)) {
    return jsonReply(403, { error: { code: 'bad_client', message: '僅接受瀏覽器或官方 App 存取' } });
  }
  // 来源白名单（在缓存之前）
  if (!originAllowed(headers)) {
    return jsonReply(403, { error: { code: 'forbidden_origin', message: '不允許的來源' } });
  }

  // ── 设备令牌签发 ──
  if (mapped.internal === '/api/enroll') {
    if (method !== 'POST') return jsonReply(405, { error: { code: 'method_not_allowed', message: '只支援 POST' } });
    if (!SECRET) return jsonReply(503, { error: { code: 'not_configured', message: '令牌服務未設定' } });
    const token = signToken(ua, bucketOf());
    console.log('[world-map-api] enroll ok');
    return reply(
      200,
      { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
      JSON.stringify({ token, exp: (bucketOf() + 1) * 30 * 24 * 3600 * 1000 }),
    );
  }

  // ── 令牌校验（REQUIRE_TOKEN=1 时强制）──
  const provided = headers.get('x-wm-token') || '';
  const trusted = tokenValid(provided, ua);
  const isAmapProxy = mapped.internal.startsWith('/_AMapService/');
  if (REQUIRE_TOKEN && !trusted && !isAmapProxy) {
    return jsonReply(401, { error: { code: 'token_required', message: '請先取得存取憑證' } });
  }

  // 写回内部路径，交给 handlers
  urlObj.pathname = mapped.internal;

  // 缓存（key 含 Origin，避免跨源串用）
  const originKey = headers.get('origin') || '';
  const cacheKey = `${method} ${originKey} ${urlObj.pathname}${urlObj.search}`;
  if (method === 'GET') {
    const hit = cacheGet(cacheKey);
    if (hit) return reply(hit.status, { ...hit.headers, 'x-wm-cache': 'hit' }, hit.body, hit.isBase64Encoded);
  }

  // 日上限（数值未改动）
  const quota = takeDailyQuota(remoteAddress);
  if (quota) {
    return reply(
      429,
      { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'retry-after': '600' },
      JSON.stringify({
        error: {
          code: quota === 'ip' ? 'ip_daily_limit' : 'daily_limit',
          message: quota === 'ip' ? '當前網路今日查詢次數已達上限' : '今日查詢額度已用完，請明天再試',
        },
      }),
    );
  }

  // body 上限
  let body;
  if (method !== 'GET' && method !== 'HEAD' && event.body !== undefined && event.body !== null) {
    const buf = event.isBase64Encoded ? Buffer.from(event.body, 'base64') : Buffer.from(String(event.body));
    if (buf.length > MAX_BODY) return jsonReply(413, { error: { code: 'too_large', message: '請求內容過大' } });
    body = buf.length ? buf : undefined;
  }

  const request = new Request(urlObj.toString(), { method, headers, body });

  const started = Date.now();
  let response;
  try {
    response = await handleApiRequest(request, env, { rateLimiter, remoteAddress });
  } catch (err) {
    console.error('[world-map-api] handler crashed:', err && err.name);
    return jsonReply(500, { error: { code: 'internal', message: '伺服器錯誤' } });
  }
  if (!response) return jsonReply(404, { error: { code: 'not_found', message: 'Not Found' } });

  const outHeaders = {};
  response.headers.forEach((v, k) => {
    outHeaders[k] = v;
  });
  const buf = Buffer.from(await response.arrayBuffer());
  const ct = outHeaders['content-type'] || 'application/octet-stream';
  const textual = TEXTUAL.test(ct);

  // 日志不记录完整路径（避免日志泄露混淆段）
  console.log(`[world-map-api] ${method} ${response.status} ${Date.now() - started}ms trusted=${trusted ? 1 : 0}`);

  const payload = {
    status: response.status,
    headers: outHeaders,
    body: textual ? buf.toString('utf8') : buf.toString('base64'),
    isBase64Encoded: !textual,
  };
  if (method === 'GET' && response.status === 200 && /application\/json/i.test(ct)) {
    cacheSet(cacheKey, payload);
  }

  return reply(payload.status, payload.headers, payload.body, payload.isBase64Encoded);
}
