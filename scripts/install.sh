#!/usr/bin/env bash
# ==============================================================================
# Kuro Hub — One-Click Self-Hosted Installer (Linux / macOS / NAS)
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/jackhe-bot/kuro-hub/main/scripts/install.sh | bash
# Optional env overrides:
#   KURO_INSTALL_DIR=./kuro-hub  KURO_PORT=8787  KURO_MODE=docker|node
#   KURO_REPO_URL=https://github.com/jackhe-bot/kuro-hub.git  KURO_BRANCH=main
#   KURO_APK_MIRROR=mirrors.aliyun.com  KURO_PLUGINS=portal,iconhub,personal-notes
# ==============================================================================
set -euo pipefail

REPO_URL="${KURO_REPO_URL:-https://github.com/jackhe-bot/kuro-hub.git}"
BRANCH="${KURO_BRANCH:-main}"
INSTALL_DIR="${KURO_INSTALL_DIR:-$PWD/kuro-hub}"
PORT="${KURO_PORT:-8787}"
MODE="${KURO_MODE:-auto}"
APK_MIRROR="${KURO_APK_MIRROR:-}"
ENABLED_PLUGINS="${KURO_PLUGINS:-}"
TZ_VALUE="${TZ:-UTC}"

info()  { printf '\033[1;34m[kuro-hub]\033[0m %s\n' "$*"; }
ok()    { printf '\033[1;32m[  OK  ]\033[0m %s\n' "$*"; }
warn()  { printf '\033[1;33m[ WARN ]\033[0m %s\n' "$*"; }
error() { printf '\033[1;31m[ERROR ]\033[0m %s\n' "$*" >&2; exit 1; }

need_cmd() { command -v "$1" >/dev/null 2>&1; }

gen_secret() {
  if need_cmd openssl; then
    openssl rand -hex 24
  elif need_cmd node; then
    node -e "console.log(require('node:crypto').randomBytes(24).toString('hex'))"
  else
    LC_ALL=C tr -dc 'a-f0-9' </dev/urandom | head -c 48
  fi
}

detect_mode() {
  if [[ "$MODE" == "docker" || "$MODE" == "node" ]]; then
    return
  fi
  if need_cmd docker && docker compose version >/dev/null 2>&1; then
    MODE="docker"
  elif need_cmd node; then
    local major
    major="$(node -p "process.versions.node.split('.')[0]" 2>/dev/null || echo 0)"
    if (( major >= 22 )); then
      MODE="node"
    else
      error "检测到 Node.js v${major}（需 >= 22，推荐 24+）且未安装 Docker Compose，请先安装 Docker 或 Node.js 24。"
    fi
  else
    error "未检测到 Docker Compose 或 Node.js 22+，请先安装其中之一后重试。"
  fi
}

clone_or_update() {
  if [[ -d "$INSTALL_DIR/.git" ]]; then
    info "检测到已有目录 ${INSTALL_DIR}，拉取最新代码 (${BRANCH})..."
    git -C "$INSTALL_DIR" fetch --prune origin
    git -C "$INSTALL_DIR" checkout "$BRANCH"
    git -C "$INSTALL_DIR" pull --ff-only origin "$BRANCH"
  elif [[ -f "$PWD/package.json" && -f "$PWD/server/index.mjs" ]]; then
    INSTALL_DIR="$PWD"
    info "在当前仓库目录直接部署：${INSTALL_DIR}"
  else
    need_cmd git || error "请先安装 git"
    info "克隆 Kuro Hub 到 ${INSTALL_DIR}..."
    git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$INSTALL_DIR"
  fi
}

prepare_env_and_dirs() {
  cd "$INSTALL_DIR"
  mkdir -p data extensions

  # Prevent EACCES when container runs as non-root UID 1000 on Linux hosts
  if [[ "$MODE" == "docker" && "$(uname -s)" == "Linux" ]]; then
    if [[ "$(id -u)" == "0" ]]; then
      chown -R 1000:1000 data || true
    else
      chmod u+rwx data || true
    fi
  fi

  if [[ ! -f .env ]]; then
    info "生成初始化 .env 配置文件..."
    cp .env.example .env
    local webhook_secret
    webhook_secret="$(gen_secret)"
    if [[ "$(uname -s)" == "Darwin" ]]; then
      sed -i '' "s|^PORT=.*|PORT=${PORT}|" .env || true
      sed -i '' "s|^BASE_URL=.*|BASE_URL=http://127.0.0.1:${PORT}|" .env || true
      sed -i '' "s|^TZ=.*|TZ=${TZ_VALUE}|" .env || true
      sed -i '' "s|^WEBHOOK_SECRET=.*|WEBHOOK_SECRET=${webhook_secret}|" .env || true
    else
      sed -i "s|^PORT=.*|PORT=${PORT}|" .env || true
      sed -i "s|^BASE_URL=.*|BASE_URL=http://127.0.0.1:${PORT}|" .env || true
      sed -i "s|^TZ=.*|TZ=${TZ_VALUE}|" .env || true
      sed -i "s|^WEBHOOK_SECRET=.*|WEBHOOK_SECRET=${webhook_secret}|" .env || true
    fi
    if [[ -n "$ENABLED_PLUGINS" ]]; then
      printf '\nKURO_ENABLED_PLUGINS=%s\n' "$ENABLED_PLUGINS" >> .env
    fi
    ok "已生成 .env（端口 ${PORT}，WEBHOOK_SECRET 已随机化）"
  else
    info "保留现有 .env 配置"
  fi
}

wait_healthy() {
  local url="http://127.0.0.1:${PORT}/livez"
  info "等待服务就绪 (${url})..."
  for _ in $(seq 1 30); do
    if need_cmd curl && curl -fsS "$url" >/dev/null 2>&1; then
      ok "Kuro Hub 启动成功！"
      printf '\n  访问地址:  http://127.0.0.1:%s\n' "$PORT"
      printf '  健康探针:  %s\n' "$url"
      printf '  数据目录:  %s/data（单插件数据库隔离位于 data/plugins/<id>/）\n' "$INSTALL_DIR"
      printf '  扩展目录:  %s/extensions\n\n' "$INSTALL_DIR"
      return 0
    fi
    sleep 1
  done
  warn "服务尚未在 30 秒内响应 /livez，请查看日志排查。"
}

start_docker() {
  cd "$INSTALL_DIR"
  local build_args=()
  if [[ -n "$APK_MIRROR" ]]; then
    export APK_MIRROR
    build_args+=(--build-arg "APK_MIRROR=${APK_MIRROR}")
  fi
  info "使用 Docker Compose 构建并启动 Kuro Hub..."
  if (( ${#build_args[@]} > 0 )); then
    docker compose build "${build_args[@]}"
    docker compose up -d
  else
    docker compose up -d --build
  fi
  wait_healthy
  info "常用运维命令：docker compose logs -f | docker compose restart | docker compose down"
}

start_node() {
  cd "$INSTALL_DIR"
  info "检测到 Node.js $(node -v)，零外部 npm 依赖直接启动..."
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
  export PORT
  nohup node server/index.mjs > "${INSTALL_DIR}/data/kuro-hub.log" 2>&1 &
  local pid=$!
  echo "$pid" > "${INSTALL_DIR}/data/kuro-hub.pid"
  ok "已后台启动（PID=${pid}，日志：${INSTALL_DIR}/data/kuro-hub.log）"
  wait_healthy
}

main() {
  info "Kuro Hub 一键部署开始..."
  detect_mode
  info "部署模式：${MODE}"
  clone_or_update
  prepare_env_and_dirs
  if [[ "$MODE" == "docker" ]]; then
    start_docker
  else
    start_node
  fi
}

main "$@"
