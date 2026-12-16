# 端到端自检：启动语义服务 + 网页开发服务器，然后走一遍「发一帧 → 收一句中文」
# 用法： powershell -NoProfile -ExecutionPolicy Bypass -File tools\verify.ps1

$ErrorActionPreference = 'Stop'
$root = 'K:\study\AAAmuln\avatar-mocap'
$verifyDir = 'K:\study\AAAmuln\.verify'
$tmpDir = 'K:\study\AAAmuln\.tmp'

New-Item -ItemType Directory -Force -Path $verifyDir, $tmpDir | Out-Null
$env:TEMP = $tmpDir
$env:TMP = $tmpDir
$env:npm_config_cache = 'K:\study\AAAmuln\.npm-cache'
$env:npm_config_userconfig = 'K:\study\AAAmuln\.npmrc'

$bridgePort = 8787
$webPort = 5199
$bridge = $null
$web = $null

# 依次试几个地址（localhost 有时只解析到 IPv6）
function Wait-Http([string[]]$urls, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    foreach ($u in $urls) {
      try {
        $r = Invoke-WebRequest -Uri $u -UseBasicParsing -TimeoutSec 3
        if ($r.StatusCode -ge 200 -and $r.StatusCode -lt 500) { return $true }
      } catch { }
    }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

try {
  Write-Output '=== 1. 启动语义服务 ==='
  $bridge = Start-Process -FilePath 'node' -ArgumentList 'bridge/server.mjs' -WorkingDirectory $root `
    -RedirectStandardOutput "$verifyDir\bridge.out.log" -RedirectStandardError "$verifyDir\bridge.err.log" `
    -PassThru -WindowStyle Hidden
  if (-not (Wait-Http @("http://127.0.0.1:$bridgePort/api/health", "http://localhost:$bridgePort/api/health") 20)) {
    throw '语义服务没有起来'
  }

  Write-Output '=== 2. 健康检查 ==='
  (Invoke-RestMethod -Uri "http://127.0.0.1:$bridgePort/api/health" -TimeoutSec 10) | ConvertTo-Json -Depth 4

  Write-Output '=== 3. 直接发一帧（挥手）==='
  $frame = @{
    v = 1; t = [DateTimeOffset]::Now.ToUnixTimeMilliseconds(); source = 'verify'; tracking = $true
    bones = @{}; hipsY = 0.85
    metrics = @{
      leftArmRaise = 12; leftElbowBend = 14; leftGesture = 'unknown'
      rightArmRaise = 152; rightElbowBend = 42; rightGesture = 'open'
      headYaw = 12; headPitch = 2; headRoll = 0
      mouthOpen = 0.12; smile = 0.66; blinkLeft = 0; blinkRight = 0; browUp = 0
    }
  }
  $body = $frame | ConvertTo-Json -Depth 6 -Compress
  $r1 = Invoke-RestMethod -Uri "http://127.0.0.1:$bridgePort/api/describe" -Method Post -Body $body `
    -ContentType 'application/json; charset=utf-8' -TimeoutSec 30
  Write-Output ("文字：" + $r1.text + "  | 来源：" + $r1.provider + " | 用时：" + $r1.latencyMs + "ms")

  Write-Output '=== 4. 启动网页开发服务器 ==='
  $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue)
  if (-not $npm) { $npm = (Get-Command npm).Source }
  $web = Start-Process -FilePath $npm.Source -ArgumentList 'run', 'dev', '--', '--port', "$webPort", '--strictPort' `
    -WorkingDirectory $root -RedirectStandardOutput "$verifyDir\web.out.log" -RedirectStandardError "$verifyDir\web.err.log" `
    -PassThru -WindowStyle Hidden
  if (-not (Wait-Http @("http://localhost:$webPort/", "http://127.0.0.1:$webPort/") 60)) {
    Get-Content "$verifyDir\web.out.log" -Encoding UTF8 -ErrorAction SilentlyContinue | Select-Object -Last 10
    Get-Content "$verifyDir\web.err.log" -Encoding UTF8 -ErrorAction SilentlyContinue | Select-Object -Last 10
    throw '网页服务器没有起来'
  }

  Write-Output '=== 5. 网页首页 ==='
  $homePage = $null
  foreach ($u in @("http://localhost:$webPort/", "http://127.0.0.1:$webPort/")) {
    try { $homePage = Invoke-WebRequest -Uri $u -UseBasicParsing -TimeoutSec 20; $base = $u; break } catch { }
  }
  Write-Output ("HTTP " + $homePage.StatusCode + "，" + $homePage.RawContentLength + " 字节  (" + $base + ")")

  Write-Output '=== 6. 通过网页代理再发一帧（走 /api 代理，等价于浏览器里的调用）==='
  $frame.metrics.rightArmRaise = 118
  $frame.metrics.rightGesture = 'thumb_up'
  $frame.metrics.smile = 0.82
  $body2 = $frame | ConvertTo-Json -Depth 6 -Compress
  $r2 = Invoke-RestMethod -Uri "$($base)api/describe" -Method Post -Body $body2 `
    -ContentType 'application/json; charset=utf-8' -TimeoutSec 30
  Write-Output ("文字：" + $r2.text + "  | 来源：" + $r2.provider + " | 用时：" + $r2.latencyMs + "ms")

  Write-Output '=== 7. 最近记录 ==='
  $last = Invoke-RestMethod -Uri "http://127.0.0.1:$bridgePort/api/last?n=3" -TimeoutSec 10
  Write-Output ("共 " + $last.items.Count + " 条，最新：" + $last.items[0].text)

  Write-Output ''
  Write-Output '=== 全部检查通过 ==='
} finally {
  if ($web) { & taskkill /PID $web.Id /T /F 2>&1 | Out-Null }
  if ($bridge) { & taskkill /PID $bridge.Id /T /F 2>&1 | Out-Null }
  Start-Sleep -Milliseconds 500
}


