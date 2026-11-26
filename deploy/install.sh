#!/usr/bin/env bash
# World Map — 腾讯云一键部署（Ubuntu / Debian / CentOS / TencentOS）
# 用法（在服务器上，root 或 sudo）：
#   sudo bash install.sh                 # Docker 方式（推荐）
#   sudo bash install.sh --native        # 无 Docker：Node20 + systemd
#   sudo bash install.sh --domain map.example.com   # 顺带申请 Let's Encrypt 证书
set -euo pipefail

APP_DIR=/opt/world-map
DOMAIN=""
MODE=docker
for arg in "$@"; do
  case "$arg" in
    --native) MODE=native ;;
    --domain) : ;;
    --domain=*) DOMAIN="${arg#*=}" ;;
    *) [ -n "${PREV:-}" ] && [ "$PREV" = "--domain" ] && DOMAIN="$arg"; PREV="$arg" ;;
  esac
done
# 兼容 `--domain xxx` 形式
if [ -z "$DOMAIN" ]; then
  for ((i=1;i<=$#;i++)); do
    if [ "${!i}" = "--domain" ]; then j=$((i+1)); DOMAIN="${!j:-}"; fi
  done
fi

log() { printf '\033[1;32m[world-map]\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m[world-map]\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m[world-map]\033[0m %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "请用 root 或 sudo 运行"

if command -v apt-get >/dev/null 2>&1; then PKG=apt
elif command -v dnf >/dev/null 2>&1; then PKG=dnf
elif command -v yum >/dev/null 2>&1; then PKG=yum
else die "未识别的发行版（需要 apt/dnf/yum）"; fi
log "包管理器：$PKG，部署方式：$MODE"

pkg_install() {
  case $PKG in
    apt) DEBIAN_FRONTEND=noninteractive apt-get install -y -q "$@" ;;
    dnf) dnf install -y -q "$@" ;;
    yum) yum install -y -q "$@" ;;
  esac
}

# ---------- 0. 基础依赖 ----------
if [ "$PKG" = apt ]; then
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q
  pkg_install ca-certificates curl tar gzip openssl nginx
else
  pkg_install ca-certificates curl tar gzip nginx
fi

# ---------- 1. 落地应用代码 ----------
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
[ -f "$SRC_DIR/world-map-app.tar.gz" ] || die "缺少 world-map-app.tar.gz（请与本脚本放同一目录）"
mkdir -p "$APP_DIR"
tar -xzf "$SRC_DIR/world-map-app.tar.gz" -C "$APP_DIR"
log "代码已解压到 $APP_DIR"

# ---------- 2. .env ----------
if [ -f "$SRC_DIR/.env" ] && [ ! -f "$APP_DIR/.env" ]; then
  cp "$SRC_DIR/.env" "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
  log "已使用随包上传的 .env（含高德 Key）"
fi
if [ ! -f "$APP_DIR/.env" ]; then
  cat > "$APP_DIR/.env" <<'ENVEOF'
# ===== World Map 环境变量 =====
# 必填：高德「Web服务」Key（/api/search、/api/route 等代理用）
AMAP_KEY=
# 必填：高德「Web端(JS API)」Key 与安全密钥（没有这两项，页面不显示底图）
AMAP_JS_KEY=
AMAP_JS_SECURITY_CODE=
# 允许跨域调用 /api 的来源（逗号分隔，留空=不限制本站同源）
ALLOWED_ORIGINS=
PORT=8787
HOST=0.0.0.0
# 选填：天地图 / Mapbox / Google 图砖 / 邮箱登录
TIANDITU_TK=
MAPBOX_TOKEN=
GOOGLE_MAPS_TILE_KEY=
MAIL_PROVIDER=
MAIL_FROM=
MAIL_FROM_NAME=World Map
BREVO_API_KEY=
RESEND_API_KEY=
MAIL_DAILY_LIMIT=200
AUTH_SECRET=
# 限流参数
RATE_BURST=30
RATE_PER_SEC=0.5
GLOBAL_BURST=200
GLOBAL_PER_SEC=0.02
ENVEOF
  chmod 600 "$APP_DIR/.env"
  warn "已生成 $APP_DIR/.env —— 请填入 AMAP_KEY / AMAP_JS_KEY / AMAP_JS_SECURITY_CODE 后重启服务"
  warn "高德 Key 申请：https://console.amap.com/dev/key/app （Web服务 一个，Web端(JS API) 一个）"
fi

mkdir -p "$APP_DIR/public"

if [ "$MODE" = docker ]; then
  # ---------- 3a. Docker ----------
  if ! command -v docker >/dev/null 2>&1; then
    log "安装 Docker（腾讯云镜像源）"
    if [ "$PKG" = apt ]; then
      install -m 0755 -d /etc/apt/keyrings
      curl -fsSL https://mirrors.cloud.tencent.com/docker-ce/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc 2>/dev/null || \
        curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
      chmod a+r /etc/apt/keyrings/docker.asc
      . /etc/os-release
      echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://mirrors.cloud.tencent.com/docker-ce/linux/ubuntu ${VERSION_CODENAME} stable" \
        > /etc/apt/sources.list.d/docker.list
      apt-get update -q
      pkg_install docker-ce docker-ce-cli containerd.io docker-compose-plugin
    else
      curl -fsSL https://get.docker.com | sh
    fi
  fi
  systemctl enable --now docker >/dev/null 2>&1 || true

  cp "$SRC_DIR/docker-compose.yml" "$APP_DIR/docker-compose.yml"
  cp "$SRC_DIR/Dockerfile" "$APP_DIR/Dockerfile"
  cd "$APP_DIR"
  log "构建镜像并启动容器"
  docker compose up -d --build
  sleep 3
  docker compose ps
else
  # ---------- 3b. Native Node + systemd ----------
  if ! command -v node >/dev/null 2>&1 || [ "$(node -v | tr -d 'v' | cut -d. -f1)" -lt 20 ]; then
    log "安装 Node.js 20（腾讯云镜像源）"
    if [ "$PKG" = apt ]; then
      curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
      pkg_install nodejs
    else
      curl -fsSL https://rpm.nodesource.com/setup_20.x | bash -
      pkg_install nodejs
    fi
  fi
  node -v

  id -u worldmap >/dev/null 2>&1 || useradd --system --home "$APP_DIR" --shell /usr/sbin/nologin worldmap
  chown -R worldmap:worldmap "$APP_DIR"

  cat > /etc/systemd/system/world-map.service <<'UNIT'
[Unit]
Description=World Map (Node static + API proxy)
After=network.target

[Service]
Type=simple
User=worldmap
WorkingDirectory=/opt/world-map
EnvironmentFile=/opt/world-map/.env
Environment=HOST=127.0.0.1
Environment=PORT=8787
ExecStart=/usr/bin/node server/server.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/world-map
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
UNIT

  systemctl daemon-reload
  systemctl enable --now world-map
  sleep 2
  systemctl --no-pager --full status world-map | head -n 15
fi

# ---------- 4. Nginx ----------
cp "$SRC_DIR/nginx-world-map.conf" /etc/nginx/conf.d/world-map.conf
if [ -n "$DOMAIN" ]; then
  sed -i "s/server_name _;/server_name $DOMAIN;/" /etc/nginx/conf.d/world-map.conf
fi
# 某些镜像默认站点占用 80
rm -f /etc/nginx/sites-enabled/default 2>/dev/null || true
nginx -t && systemctl enable --now nginx && systemctl reload nginx
log "Nginx 已就绪"

# ---------- 5. 防火墙 ----------
if command -v ufw >/dev/null 2>&1; then ufw allow 80/tcp >/dev/null 2>&1 || true; ufw allow 443/tcp >/dev/null 2>&1 || true; fi
if command -v firewall-cmd >/dev/null 2>&1 && firewall-cmd --state >/dev/null 2>&1; then
  firewall-cmd --permanent --add-service=http >/dev/null; firewall-cmd --permanent --add-service=https >/dev/null; firewall-cmd --reload >/dev/null
fi

# ---------- 6. HTTPS ----------
if [ -n "$DOMAIN" ]; then
  log "申请 Let's Encrypt 证书：$DOMAIN"
  if [ "$PKG" = apt ]; then pkg_install certbot python3-certbot-nginx; else pkg_install certbot python3-certbot-nginx || true; fi
  certbot --nginx -d "$DOMAIN" --non-interactive --agree-tos -m "admin@$DOMAIN" --redirect || warn "certbot 失败，可稍后手动执行：certbot --nginx -d $DOMAIN"
fi

# ---------- 7. 自检 ----------
IP=$(curl -s --max-time 5 https://api.ipify.org || hostname -I | awk '{print $1}')
log "自检："
curl -s -o /dev/null -w "  /            -> %{http_code}\n" "http://127.0.0.1/" || true
curl -s -o /dev/null -w "  /api/config  -> %{http_code}\n" "http://127.0.0.1/api/config" || true

cat <<EOF

========== 部署完成 ==========
网页地址： http://${DOMAIN:-$IP}/
配置文件： $APP_DIR/.env   （改完执行：$([ "$MODE" = docker ] && echo 'cd /opt/world-map && docker compose up -d' || echo 'systemctl restart world-map')）
日志：     $([ "$MODE" = docker ] && echo 'docker compose -f /opt/world-map/docker-compose.yml logs -f' || echo 'journalctl -u world-map -f')
腾讯云控制台记得放行安全组 80/443 端口。
EOF
