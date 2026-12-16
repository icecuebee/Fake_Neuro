# 无头浏览器冒烟测试：真的把网页打开一次，看有没有白屏/报错，面板有没有出字
# 用法： powershell -NoProfile -ExecutionPolicy Bypass -File tools\smoke-browser.ps1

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
    -RedirectStandardOutput "$outDir\smoke-bridge.out.log" -RedirectStandardError "$outDir\smoke-bridge.err.log" -PassThru -WindowStyle Hidden
  $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue); if (-not $npm) { $npm = (Get-Command npm).Source }
  $web = Start-Process -FilePath $npm.Source -ArgumentList 'run', 'dev', '--', '--port', "$webPort", '--strictPort' `
    -WorkingDirectory $root -RedirectStandardOutput "$outDir\smoke-web.out.log" -RedirectStandardError "$outDir\smoke-web.err.log" -PassThru -WindowStyle Hidden

  if (-not (Wait-Http @("http://127.0.0.1:$bridgePort/api/health") 20)) { throw '桥接服务没起来' }
  if (-not (Wait-Http @("http://localhost:$webPort/?sim=1", "http://127.0.0.1:$webPort/") 60)) { throw '网页服务没起来' }

  Write-Output '网页已就绪，开始用无头 Chrome 打开…'
  $profile = Join-Path $tmpDir 'chrome-profile'
  $args = @(
    '--headless=new', '--disable-gpu-sandbox', '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    "--user-data-dir=$profile",
    '--virtual-time-budget=25000',
    '--enable-logging=stderr', '--log-level=0',
    '--dump-dom',
    "http://localhost:$webPort/?sim=1"
  )
  $domFile = "$outDir\dom.html"
  $chromeErr = "$outDir\chrome.err.log"
  $proc = Start-Process -FilePath $chrome -ArgumentList $args -RedirectStandardOutput $domFile -RedirectStandardError $chromeErr -PassThru -Wait
  $dom = Get-Content $domFile -Raw -Encoding UTF8 -ErrorAction SilentlyContinue
  if (-not $dom) { $dom = '' }
  Write-Output ("Chrome exit=" + $proc.ExitCode + "  DOM 长度：" + $dom.Length)

  Write-Output '=== 面板文字 ==='
  ($dom -split "`n" | Select-String -Pattern '她的|正在|你站着|你正在|镜头前|连不上' | Select-Object -First 6) | ForEach-Object { $_.ToString().Trim() }

  Write-Output '=== 浏览器报错（关键行）==='
  Get-Content "$outDir\chrome.err.log" -Encoding UTF8 -ErrorAction SilentlyContinue |
    Select-String -Pattern 'ERROR|Error|Uncaught|WebGL|THREE' | Select-Object -First 15 | ForEach-Object { $_.ToString().Trim() }

  Write-Output '=== 语义服务收到的帧 ==='
  Get-Content "$outDir\smoke-bridge.out.log" -Encoding UTF8 -ErrorAction SilentlyContinue | Select-Object -Last 6
} finally {
  if ($web) { & taskkill /PID $web.Id /T /F 2>&1 | Out-Null }
  if ($bridge) { & taskkill /PID $bridge.Id /T /F 2>&1 | Out-Null }
}



