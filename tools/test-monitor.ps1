# 验证「网页只当监视器」：VMC 测试发送端持续发数据，看页面是否显示 Warudo 来源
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
$procs = @()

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
  foreach ($port in @(8787, 5173, 5199)) {
    $line = netstat -ano | Select-String 'LISTENING' | Select-String ":$port\s" | Select-Object -First 1
    if ($line) { $procId = [int](($line.ToString() -split '\s+')[-1]); & taskkill /PID $procId /T /F 2>&1 | Out-Null }
  }
  Start-Sleep -Milliseconds 500

  $procs += Start-Process -FilePath 'node' -ArgumentList 'bridge/server.mjs' -WorkingDirectory $root `
    -RedirectStandardOutput "$outDir\mon-bridge.out.log" -RedirectStandardError "$outDir\mon-bridge.err.log" -PassThru -WindowStyle Hidden
  $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue); if (-not $npm) { $npm = (Get-Command npm).Source }
  $procs += Start-Process -FilePath $npm.Source -ArgumentList 'run', 'dev', '--', '--port', "$webPort", '--strictPort' `
    -WorkingDirectory $root -RedirectStandardOutput "$outDir\mon-web.out.log" -RedirectStandardError "$outDir\mon-web.err.log" -PassThru -WindowStyle Hidden

  if (-not (Wait-Http @("http://127.0.0.1:$bridgePort/api/health") 20)) { throw '桥接服务没起来' }
  if (-not (Wait-Http @("http://localhost:$webPort/", "http://127.0.0.1:$webPort/") 60)) { throw '网页服务没起来' }

  # 持续发 40 秒假 VMC
  $procs += Start-Process -FilePath 'node' -ArgumentList "$root\..\tools\vmc-test-sender.mjs", '40' -PassThru -WindowStyle Hidden -RedirectStandardOutput "$outDir\mon-sender.out.log"
  Start-Sleep -Seconds 3

  $domFile = "$outDir\dom-monitor.html"
  $profDir = Join-Path $tmpDir ("chrome-mon-" + [guid]::NewGuid().ToString("N"))
  $chromeArgs = @(
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
    '--window-size=1440,900', '--hide-scrollbars',
    "--user-data-dir=$profDir", '--virtual-time-budget=8000', '--screenshot=K:\study\AAAmuln\.verify\face-shot.png', '--dump-dom',
    "http://localhost:$webPort/"
  )
  $cp = Start-Process -FilePath $chrome -ArgumentList $chromeArgs -PassThru -RedirectStandardOutput $domFile -RedirectStandardError "$outDir\chrome-mon.err"
  if (-not (Wait-Process -Id $cp.Id -Timeout 240 -ErrorAction SilentlyContinue)) { Stop-Process -Id $cp.Id -Force -ErrorAction SilentlyContinue }

  $dom = Get-Content $domFile -Raw -Encoding UTF8
  Write-Output ("DOM 长度: " + $dom.Length)
  foreach ($p in @('Warudo 骨骼', '你站着', '笑')) {
    Write-Output ("  含 '" + $p + "': " + $dom.Contains($p))
  }
  if ($dom -match '>[^<]*你(站着|正在)[^<]*<') { Write-Output ("  句子: " + $Matches[0].Trim('<','>')) }
} finally {
  foreach ($p in $procs) { if ($p -and -not $p.HasExited) { & taskkill /PID $p.Id /T /F 2>&1 | Out-Null } }
  Start-Sleep -Milliseconds 500
}






