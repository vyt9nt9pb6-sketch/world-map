# CloudBase（腾讯云开发）部署

把本站部署成「静态托管 + 云函数」：静态资源和 API 分属两个域名，前端通过 `__WM_API_BASE__` 指向 API。

## 为什么不能同域

CloudBase 的内置域名 `*.tcloudbaseapp.com` 属于系统域名，**不允许手动添加 HTTP 路由**
（`tcb routes add` 会返回 `is a system internal domain, manual creation or modification is not supported`），
所以 `/api` 无法和静态页共用一个域名。方案是：

```
页面 / 资源  → 静态托管（CDN）
/api/<segment>/*  → 云函数 world-map-api → 高德 Web 服务
```

前端因此需要两处配合：
- `public/index.html` 注入 `window.__WM_API_BASE__ = 'https://<env>.service.tcloudbase.com/api/<segment>'`
- `public/js/lib/api.js` 用该基址拼请求，并自动 `/enroll` 取令牌

## 一、准备

```bash
npm i -g @cloudbase/cli
tcb login                       # 或在有浏览器的机器上 tcb login --flow web
tcb env list
```

## 二、生成配置

```bash
cp cloudbaserc.example.json cloudbaserc.json
openssl rand -hex 32     # → 填进 API_SECRET
openssl rand -hex 8      # → 填进 API_SEGMENT（同时用在 SERVICE_HOST 和 index.html）
```

`cloudbaserc.json` 含密钥，已在 `.gitignore` 中排除，**不要提交**。

## 三、打包并部署云函数

```bash
npm i --no-save esbuild
npx esbuild cloudbase/index.src.js --bundle --format=cjs --platform=node --target=node18 \
  --outfile=functions/world-map-api/index.js

tcb fn deploy world-map-api --cwd . --force --yes
```

首次部署会创建函数；`--path` 参数用于创建 HTTP 访问服务路径：

```bash
tcb fn deploy world-map-api --cwd . --force --yes --path /api
```

## 四、上传静态资源

```bash
tcb hosting deploy public / -e <env-id>
```

## 五、把混淆路径写进页面

编辑 `public/index.html`：

```html
<script>window.__WM_API_BASE__ = 'https://<env-id>.service.tcloudbase.com/api/<segment>';</script>
```

改完重新上传静态资源（第三步之后执行第四步）。

## 六、验证

```bash
UA='Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/116 Mobile Safari/537.36'
API='https://<env-id>.service.tcloudbase.com/api/<segment>'

curl -s -o /dev/null -w '%{http_code}\n' -A "$UA" -H "Origin: https://<env-id>-<suffix>.tcloudbaseapp.com" "$API/config"   # 401（未带令牌）
TOKEN=$(curl -s -X POST -A "$UA" -H "Origin: ..." "$API/enroll" | jq -r .token)
curl -s -A "$UA" -H "Origin: ..." -H "x-wm-token: $TOKEN" "$API/config"   # 200，features.amap3d=true
```

## 七、接口加固（已内置）

| 机制 | 说明 | 环境变量 |
|---|---|---|
| 路径混淆 | 只接受 `/api/<segment>/...`，旧路径 `/api/config` 返回 404 | `API_SEGMENT` |
| 设备令牌 | `POST /api/<segment>/enroll` 换 HMAC token（30 天），缺失返回 401 | `API_SECRET`、`REQUIRE_TOKEN` |
| UA 门槛 | 只接受浏览器 / `WorldMapAndroid/` 的 UA | — |
| 来源白名单 | `Origin`（无则 `Referer`）必须是站点域名，且在查缓存之前校验 | `ALLOWED_ORIGINS` |
| 结果缓存 | GET 成功 JSON 缓存 180 秒，重复查询不打高德；缓存 key 含 Origin | `CACHE_TTL_SEC` |
| 日上限 | 全站 + 单 IP 双层，超限 429 | `DAILY_LIMIT`、`IP_DAILY_LIMIT` |
| 平台 QPS | 网关层限流（`tcb routes edit` 的 `qpsPolicy`） | — |

`/_AMapService/*` 豁免令牌校验（高德 JS API 用 `<script>` 请求，带不了自定义头），但仍受 UA / 来源 / 限额约束。

> 说明：网页是公开的，混淆段和令牌都能被使用者在开发者工具里看到。这些措施的作用是抬高门槛并把损失封顶，
> 真正的兜底是 `DAILY_LIMIT` / `IP_DAILY_LIMIT` 与高德控制台的每日配额。

## 八、常见问题

| 现象 | 处理 |
|---|---|
| 页面 401 白屏 | 检查 `REQUIRE_TOKEN`；客户端取不到令牌时先设为 `0` 恢复 |
| 页面无底图、控制台 `INVALID_USER_KEY` | 高德 Key 平台选错（要「Web端(JS API)」） |
| 搜索/路线 500 `USERKEY_PLAT_NOMATCH` | `AMAP_KEY` 要用「Web服务」平台的 Key |
| `tcb routes add` 报系统域名 | 内置域名不支持自定义路由，改走 `fn deploy --path /api` |
| 函数超时 | 检查 `timeout`（默认 20s），以及高德接口响应 |

## 九、持久化存储（必需，否则登录/收藏会随机失效）

云函数**无状态**：每次请求可能落在不同实例，内存不共享。不接数据库时，验证码、会话、收藏、足迹都会随机丢失（表现为「验证码不正確或已過期」「登入後又變回未登入」）。

CloudBase PostgreSQL 版**没有**「主机/端口/密码」连接串入口，服务端访问走 **HTTP 网关（PostgREST）**：

### 1. 建表

```bash
tcb db execute -e <envId> --sql "create table if not exists public.kv (k text primary key, v text not null, exp bigint)"
```

### 2. 创建 API Key

控制台 → **身份认证** → API Key（类型选服务端 / `service_role`），复制那串 JWT。

### 3. 配置环境变量

```
PG_REST_URL=https://<env-id>.api.tcloudbasegateway.com/v1/rdb/rest
PG_API_KEY=<上一步的 JWT>
```

### 4. 适配层

`cloudbase/pg-kv.js` 把 `get / put / delete` 映射成 PostgREST 调用（`exp` 列存毫秒时间戳，过期即视为不存在）。
数据库异常时自动降级到内存，避免整站 500。

> 注意：`core/store.js` 会把注入的 KV 再包一层 `WorkersKv`，把 `{ttl}` 改写成 `{expirationTtl}`，
> 所以适配器必须两种字段都认，否则写入的过期时间会是 0（永不过期）。
