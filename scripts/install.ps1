<#
.SYNOPSIS
  Kuro Hub — Windows One-Click Self-Hosted Installer (PowerShell 7 / 5.1)
.EXAMPLE
  irm https://raw.githubusercontent.com/jackhe-bot/kuro-hub/main/scripts/install.ps1 | iex
.EXAMPLE
  .\scripts\install.ps1 -Mode node -Port 8787
#>
param(
  [string]$RepoUrl = $(if ($env:KURO_REPO_URL) { $env:KURO_REPO_URL } else { 'https://github.com/jackhe-bot/kuro-hub.git' }),
  [string]$Branch = $(if ($env:KURO_BRANCH) { $env:KURO_BRANCH } else { 'main' }),
  [string]$InstallDir = $(if ($env:KURO_INSTALL_DIR) { $env:KURO_INSTALL_DIR } else { Join-Path (Get-Location) 'kuro-hub' }),
  [int]$Port = $(if ($env:KURO_PORT) { [int]$env:KURO_PORT } else { 8787 }),
  [ValidateSet('auto', 'docker', 'node')]
  [string]$Mode = $(if ($env:KURO_MODE) { $env:KURO_MODE } else { 'auto' }),
  [string]$ApkMirror = $(if ($env:KURO_APK_MIRROR) { $env:KURO_APK_MIRROR } else { '' })
)

$ErrorActionPreference = 'Stop'

function Write-Info([string]$Msg) { Write-Host "[kuro-hub] $Msg" -ForegroundColor Cyan }
function Write-Ok([string]$Msg)   { Write-Host "[  OK  ] $Msg" -ForegroundColor Green }
function Write-Warn([string]$Msg) { Write-Host "[ WARN ] $Msg" -ForegroundColor Yellow }

function New-RandomHex([int]$Bytes = 24) {
  $buf = New-Object byte[] $Bytes
  [System.Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($buf)
  return ([System.BitConverter]::ToString($buf) -replace '-', '').ToLowerInvariant()
}

if ($Mode -eq 'auto') {
  $hasDocker = $false
  if (Get-Command docker -ErrorAction SilentlyContinue) {
    docker compose version *> $null
    if ($LASTEXITCODE -eq 0) { $hasDocker = $true }
  }
  if ($hasDocker) {
    $Mode = 'docker'
  } elseif (Get-Command node -ErrorAction SilentlyContinue) {
    $major = [int]((node -p "process.versions.node.split('.')[0]").Trim())
    if ($major -ge 22) {
      $Mode = 'node'
    } else {
      throw "检测到 Node.js v$major（需 >= 22，推荐 24+）且未检测到 Docker Compose。"
    }
  } else {
    throw "未检测到 Docker Compose 或 Node.js 22+，请先安装其中之一后重试。"
  }
}

Write-Info "部署模式：$Mode"

if ((Test-Path (Join-Path (Get-Location) 'package.json')) -and (Test-Path (Join-Path (Get-Location) 'server\index.mjs'))) {
  $InstallDir = (Get-Location).Path
  Write-Info "在当前仓库目录直接部署：$InstallDir"
} elseif (Test-Path (Join-Path $InstallDir '.git')) {
  Write-Info "更新已有仓库：$InstallDir"
  git -C $InstallDir fetch --prune origin
  git -C $InstallDir checkout $Branch
  git -C $InstallDir pull --ff-only origin $Branch
} else {
  if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw "请先安装 git" }
  Write-Info "克隆 Kuro Hub 到 $InstallDir..."
  git clone --depth 1 --branch $Branch $RepoUrl $InstallDir
}

Set-Location $InstallDir
New-Item -ItemType Directory -Force -Path 'data', 'extensions' | Out-Null

if (-not (Test-Path '.env')) {
  Write-Info "生成初始化 .env..."
  $envContent = Get-Content '.env.example' -Raw
  $secret = New-RandomHex 24
  $envContent = $envContent -replace '(?m)^PORT=.*', "PORT=$Port"
  $envContent = $envContent -replace '(?m)^BASE_URL=.*', "BASE_URL=http://127.0.0.1:$Port"
  $envContent = $envContent -replace '(?m)^WEBHOOK_SECRET=.*', "WEBHOOK_SECRET=$secret"
  Set-Content -Path '.env' -Value $envContent -Encoding UTF8
  Write-Ok "已生成 .env（端口 $Port，WEBHOOK_SECRET 已随机化）"
} else {
  Write-Info "保留现有 .env 配置"
}

if ($Mode -eq 'docker') {
  Write-Info "使用 Docker Compose 构建并启动 Kuro Hub..."
  if ($ApkMirror) {
    $env:APK_MIRROR = $ApkMirror
    docker compose build --build-arg "APK_MIRROR=$ApkMirror"
    docker compose up -d
  } else {
    docker compose up -d --build
  }
} else {
  Write-Info "零外部 npm 依赖，使用 Node.js $(node -v) 后台启动..."
  foreach ($line in Get-Content '.env') {
    if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$') {
      [System.Environment]::SetEnvironmentVariable($Matches[1], $Matches[2].Trim('"').Trim("'"), 'Process')
    }
  }
  $env:PORT = "$Port"
  $logPath = Join-Path $InstallDir 'data\kuro-hub.log'
  $errPath = Join-Path $InstallDir 'data\kuro-hub.err.log'
  $proc = Start-Process -FilePath 'node' -ArgumentList 'server/index.mjs' -WorkingDirectory $InstallDir `
    -RedirectStandardOutput $logPath -RedirectStandardError $errPath -WindowStyle Hidden -PassThru
  Set-Content -Path (Join-Path $InstallDir 'data\kuro-hub.pid') -Value "$($proc.Id)"
  Write-Ok "已后台启动（PID=$($proc.Id)，日志：$logPath）"
}

$livez = "http://127.0.0.1:$Port/livez"
Write-Info "等待服务就绪 ($livez)..."
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  try {
    $r = Invoke-WebRequest -Uri $livez -UseBasicParsing -TimeoutSec 2
    if ($r.StatusCode -eq 200) { $ready = $true; break }
  } catch {}
  Start-Sleep -Seconds 1
}

if ($ready) {
  Write-Ok "Kuro Hub 启动成功！"
  Write-Host ""
  Write-Host "  访问地址:  http://127.0.0.1:$Port" -ForegroundColor White
  Write-Host "  健康探针:  $livez" -ForegroundColor Gray
  Write-Host "  数据目录:  $InstallDir\data（单插件数据库隔离位于 data\plugins\<id>\）" -ForegroundColor Gray
  Write-Host "  扩展目录:  $InstallDir\extensions" -ForegroundColor Gray
  Write-Host ""
} else {
  Write-Warn "服务尚未在 30 秒内响应 /livez，请检查容器或日志文件。"
}
