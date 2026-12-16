# 三种情况各开一次无头浏览器：正常、安全模式、没有 WebGL、故意崩溃
# 用法： powershell -NoProfile -ExecutionPolicy Bypass -File tools\smoke-cases.ps1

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

function Shot([string]$name, [string]$pathAndQuery, [string[]]$extra) {
  $domFile = Join-Path $outDir "dom-$name.html"
  $errFile = Join-Path $outDir "chrome-$name.err"
  $profDir = Join-Path $tmpDir ("chrome-$name-" + [guid]::NewGuid().ToString("N"))
  $chromeArgs = @(
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--window-size=1440,900',
    "--user-data-dir=$profDir",
    '--virtual-time-budget=22000',
    '--dump-dom',
    "http://localhost:$webPort/$pathAndQuery"
  ) + $extra
  $p = Start-Process -FilePath $chrome -ArgumentList $chromeArgs -PassThru -RedirectStandardOutput $domFile -RedirectStandardError $errFile
  if (-not (Wait-Process -Id $p.Id -Timeout 120 -ErrorAction SilentlyContinue)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  $dom = if (Test-Path $domFile) { Get-Content $domFile -Raw -Encoding UTF8 } else { '' }
  Write-Output ("--- " + $name + " （" + $dom.Length + " 字符）---")
  foreach ($pattern in @('她的「眼睛」', '页面没能启动', '显示不了 3D', '你站着', '你正在', '镜头前', 'test', '正在读第一帧')) {
    if ($dom -like "*$pattern*") { Write-Output ("   命中：" + $pattern) }
  }
  if ($dom -match '页面没能启动[^<]*') { Write-Output ("   提示页标题：" + $Matches[0]) }
  if ($dom -match '测试崩溃[^<]{0,40}') { Write-Output ("   错误文本：" + $Matches[0]) }
}

try {
  $bridge = Start-Process -FilePath 'node' -ArgumentList 'bridge/server.mjs' -WorkingDirectory $root `
    -RedirectStandardOutput "$outDir\cases-bridge.out.log" -RedirectStandardError "$outDir\cases-bridge.err.log" -PassThru -WindowStyle Hidden
  $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue); if (-not $npm) { $npm = (Get-Command npm).Source }
  $web = Start-Process -FilePath $npm.Source -ArgumentList 'run', 'dev', '--', '--port', "$webPort", '--strictPort' `
    -WorkingDirectory $root -RedirectStandardOutput "$outDir\cases-web.out.log" -RedirectStandardError "$outDir\cases-web.err.log" -PassThru -WindowStyle Hidden

  if (-not (Wait-Http @("http://127.0.0.1:$bridgePort/api/health") 20)) { throw '桥接服务没起来' }
  if (-not (Wait-Http @("http://localhost:$webPort/", "http://127.0.0.1:$webPort/") 60)) { throw '网页服务没起来' }
  Start-Sleep -Seconds 2

  Shot 'normal' '?sim=1' @()
  Shot 'safe' '?safe=1&sim=1' @()
  Shot 'nowebgl' '' @('--disable-webgl', '--disable-3d-apis')
  Shot 'boom' '?boom=1' @()

  Write-Output ''
  Write-Output '=== 前端报错日志 ==='
  $logPath = Join-Path $root 'bridge\logs\frontend-error.jsonl'
  if (Test-Path $logPath) {
    Get-Content $logPath -Encoding UTF8 -Tail 3 | ForEach-Object { $_.Substring(0, [Math]::Min(200, $_.Length)) }
  } else {
    Write-Output '（没有 frontend-error.jsonl）'
  }
} finally {
  if ($web) { & taskkill /PID $web.Id /T /F 2>&1 | Out-Null }
  if ($bridge) { & taskkill /PID $bridge.Id /T /F 2>&1 | Out-Null }
}


