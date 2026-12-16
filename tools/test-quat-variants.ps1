# 一次跑完四种坐标换算，各截一张图，用来看哪种姿势和发出去的骨骼一致
$ErrorActionPreference = 'Stop'
$root = 'K:\study\AAAmuln\avatar-mocap'
$outDir = 'K:\study\AAAmuln\.verify'
$tmpDir = 'K:\study\AAAmuln\.tmp'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$env:TEMP = $tmpDir; $env:TMP = $tmpDir
$env:npm_config_cache = 'K:\study\AAAmuln\.npm-cache'
$env:npm_config_userconfig = 'K:\study\AAAmuln\.npmrc'

$webPort = 5199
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
  foreach ($port in @(8787, 5199)) {
    $line = netstat -ano | Select-String 'LISTENING' | Select-String ":$port\s" | Select-Object -First 1
    if ($line) { $procId = [int](($line.ToString() -split '\s+')[-1]); & taskkill /PID $procId /T /F 2>&1 | Out-Null }
  }
  Start-Sleep -Milliseconds 500

  $procs += Start-Process -FilePath 'node' -ArgumentList 'bridge/server.mjs' -WorkingDirectory $root `
    -RedirectStandardOutput "$outDir\q-bridge.out.log" -RedirectStandardError "$outDir\q-bridge.err.log" -PassThru -WindowStyle Hidden
  $npm = (Get-Command npm.cmd -ErrorAction SilentlyContinue); if (-not $npm) { $npm = (Get-Command npm).Source }
  $procs += Start-Process -FilePath $npm.Source -ArgumentList 'run', 'dev', '--', '--port', "$webPort", '--strictPort' `
    -WorkingDirectory $root -RedirectStandardOutput "$outDir\q-web.out.log" -RedirectStandardError "$outDir\q-web.err.log" -PassThru -WindowStyle Hidden

  if (-not (Wait-Http @("http://127.0.0.1:8787/api/health") 20)) { throw '桥接服务没起来' }
  if (-not (Wait-Http @("http://localhost:$webPort/", "http://127.0.0.1:$webPort/") 60)) { throw '网页服务没起来' }

  $procs += Start-Process -FilePath 'node' -ArgumentList "$root\..\tools\vmc-test-sender.mjs", '120' -PassThru -WindowStyle Hidden -RedirectStandardOutput "$outDir\q-sender.out.log"
  Start-Sleep -Seconds 2

  foreach ($variant in @('default', 'all', 'xneg')) {
    $png = "$outDir\pose-$variant.png"
    Remove-Item $png -ErrorAction SilentlyContinue
    $profDir = Join-Path $tmpDir ("chrome-q-" + $variant + "-" + [guid]::NewGuid().ToString("N"))
    $args = @(
      '--headless=new', '--no-first-run', '--no-default-browser-check',
      '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
      '--window-size=900,900', '--hide-scrollbars',
      "--user-data-dir=$profDir", '--virtual-time-budget=12000',
      "--screenshot=$png",
      "http://localhost:$webPort/?vmcq=$variant"
    )
    $cp = Start-Process -FilePath $chrome -ArgumentList $args -PassThru -RedirectStandardError "$outDir\chrome-q-$variant.err"
    if (-not (Wait-Process -Id $cp.Id -Timeout 120 -ErrorAction SilentlyContinue)) { Stop-Process -Id $cp.Id -Force -ErrorAction SilentlyContinue }
    Write-Output ("$variant -> " + (Test-Path $png))
  }
} finally {
  foreach ($p in $procs) { if ($p -and -not $p.HasExited) { & taskkill /PID $p.Id /T /F 2>&1 | Out-Null } }
  Start-Sleep -Milliseconds 500
}



