/**
 * Cloudflare Worker：把 https://kwok.world 反向代理到 CloudBase（带边缘缓存）
 *
 * 背景：CloudBase 环境在上海，Cloudflare 回源属跨境链路，直连常出现 2–30 s 抖动。
 *       静态资源（HTML/CSS/JS/图标/瓦片）用 Cache API 缓存在边缘，命中后 TTFB ≈ 几十毫秒；
 *       /api/* 不缓存，保持实时，但在请求头里放宽重试，并把上游 5xx 原样透传便于前端提示。
 *
 * 路由：
 *   /api/*      → 云函数 HTTP 访问服务
 *   其它        → 静态托管
 */

const STATIC_HOST = 'ethnic-tiger-d0gt2q5qo564b892b-1540729315.tcloudbaseapp.com';
const API_HOST = 'ethnic-tiger-d0gt2q5qo564b892b.service.tcloudbase.com';

/** 不缓存的路径前缀 */
const NO_CACHE = ['/api/'];

/** 静态资源缓存时长（秒） */
const STATIC_TTL = 3600;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const isApi = url.pathname === '/api' || url.pathname.startsWith('/api/');

    const target = new URL(request.url);
    target.protocol = 'https:';
    target.hostname = isApi ? API_HOST : STATIC_HOST;
    target.port = '';

    const headers = new Headers(request.headers);
    headers.set('host', target.hostname);
    for (const h of [...headers.keys()]) {
      if (h.startsWith('cf-')) headers.delete(h);
    }

    // ---- API：直连，可选缓存 config（很短）----
    if (isApi) {
      const res = await doFetch(request, target, headers);
      return clean(res, false);
    }

    // ---- 静态资源：GET 走边缘缓存 ----
    const cacheable = request.method === 'GET' && !NO_CACHE.some((p) => url.pathname.startsWith(p));
    if (cacheable) {
      const cache = caches.default;
      const cacheKey = new Request(target.toString(), { method: 'GET' });
      let hit = await cache.match(cacheKey);
      if (hit) return hit;

      const res = await doFetch(request, target, headers);
      if (res.ok) {
        const body = await res.arrayBuffer();
        const out = new Response(body, {
          status: res.status,
          headers: cleanHeaders(res.headers),
        });
        out.headers.set('cache-control', `public, max-age=${STATIC_TTL}`);
        // 异步写缓存，不阻塞响应
        ctx.waitUntil(cache.put(cacheKey, out.clone()));
        return out;
      }
      return clean(res, false);
    }

    const res = await doFetch(request, target, headers);
    return clean(res, false);
  },
};

/** 回源（失败重试一次） */
async function doFetch(request, target, headers) {
  const hasBody = !['GET', 'HEAD'].includes(request.method);
  const init = () => ({
    method: request.method,
    headers,
    body: hasBody ? request.body : undefined,
    redirect: 'manual',
  });

  let lastErr;
  for (let i = 0; i < 2; i++) {
    try {
      return await fetch(target.toString(), init());
    } catch (err) {
      lastErr = err;
    }
  }
  return new Response('回源失败：' + (lastErr && lastErr.message ? lastErr.message : '网络错误'), {
    status: 502,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  });
}

function cleanHeaders(src) {
  const out = new Headers(src);
  out.delete('content-security-policy');
  out.delete('content-security-policy-report-only');
  out.delete('x-frame-options');
  return out;
}

function clean(res, allowCache) {
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers: cleanHeaders(res.headers),
  });
}
