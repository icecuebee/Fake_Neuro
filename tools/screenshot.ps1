# 截一张网页效果图（给不熟悉电脑的人看“打开之后长什么样”）
# 用法： powershell -NoProfile -ExecutionPolicy Bypass -File tools\screenshot.ps1

$ErrorActionPreference = 'Stop'
$root = 'K:\study\AAAmuln\avatar-mocap'
$outDir = 'K:\study\AAAmuln\.verify'
$tmpDir = 'K:\study\AAAmuln\.tmp'
New-Item -ItemType Directory -Force -Path $outDir, $tmpDir | Out-Null
$env:TEMP = $tmpDir; $env:TMP = $tmpDir
$env:npm_config_cache = 'K:\study\AAAmuln\.npm-cache'
$env:npm_config_userconfig = 'K:\study\AAAmuln\.npmrc'

$webPort = 5199
$bridgePort = 8787
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$bridge = $null; $web = $null

function Wait-Http([string[]]$urls, [int]$seconds) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    foreach ($u in $urls) {
      try { $r = Invoke-WebRequest -Uri $u -UseBasicParsing -TimeoutSec 3; if ($r.StatusCode -ge 200) { return $true } } catch { }
    }
    Start-Sleep -Milliseconds 500
  }
  return $false
}

try {
  $bridge = Start-Process -FilePath 'node' -ArgumentList 'bridge/server.mjs' -WorkingDirectory $root `
    -RedirectStandardOutput "$outDir\shot-bridge.out.log" -RedirectStandardError "$outDir\shot-bridge.err.log" -PassThru -WindowStyle Hidden
  $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue); if (-not $npm) { $npm = (Get-Command npm).Source }
  $web = Start-Process -FilePath $npm.Source -ArgumentList 'run', 'dev', '--', '--port', "$webPort", '--strictPort' `
    -WorkingDirectory $root -RedirectStandardOutput "$outDir\shot-web.out.log" -RedirectStandardError "$outDir\shot-web.err.log" -PassThru -WindowStyle Hidden

  if (-not (Wait-Http @("http://127.0.0.1:$bridgePort/api/health") 20)) { throw '桥接服务没起来' }
  if (-not (Wait-Http @("http://localhost:$webPort/", "http://127.0.0.1:$webPort/") 60)) { throw '网页服务没起来' }
  Start-Sleep -Seconds 2

  foreach ($item in @(
      @{ url = 'http://localhost:5199/?sim=1'; file = 'shot-sim.png' }
    )) {
    $png = Join-Path $outDir $item.file
    $chromeArgs = @(
      '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
      '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
      '--window-size=1440,900', '--hide-scrollbars',
      
      '--virtual-time-budget=22000',
      "--screenshot=$png",
      $item.url
    )
    $profDir = Join-Path $tmpDir ("chrome-shot-" + [guid]::NewGuid().ToString("N"))
    $chromeArgs += "--user-data-dir=$profDir"
    $p = Start-Process -FilePath $chrome -ArgumentList $chromeArgs -PassThru
    if (-not (Wait-Process -Id $p.Id -Timeout 120 -ErrorAction SilentlyContinue)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
    if (Test-Path $png) { Write-Output ("已生成 " + $png + "  (" + (Get-Item $png).Length + " 字节)") }
    else { Write-Output ("截图失败：" + $item.url) }
  }
} finally {
  if ($web) { & taskkill /PID $web.Id /T /F 2>&1 | Out-Null }
  if ($bridge) { & taskkill /PID $bridge.Id /T /F 2>&1 | Out-Null }
}



