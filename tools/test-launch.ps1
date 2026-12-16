# 测试「启动.bat」：不开浏览器，只看两个服务能不能被它拉起来，然后收拾干净
# 用法： powershell -NoProfile -ExecutionPolicy Bypass -File tools\test-launch.ps1

$ErrorActionPreference = 'Stop'
$root = 'K:\study\AAAmuln\avatar-mocap'

function Port-Pid([int]$port) {
  $line = netstat -ano | Select-String "LISTENING" | Select-String ":$port\s" | Select-Object -First 1
  if (-not $line) { return $null }
  return [int](($line.ToString() -split '\s+')[-1])
}

function Wait-Port([int]$port, [int]$seconds) {
  $end = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $end) {
    if (Port-Pid $port) { return $true }
    Start-Sleep -Milliseconds 700
  }
  return $false
}

Write-Output '=== 运行 启动.bat（不打开浏览器）==='
$env:HER_EYES_NO_BROWSER = '1'
$bat = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', "$root\启动.bat" -PassThru -WindowStyle Minimized
$bat | Wait-Process -Timeout 150 -ErrorAction SilentlyContinue

$bridgeUp = Wait-Port 8787 30
$webUp = Wait-Port 5173 60
Write-Output ("8787 语义服务：" + $(if ($bridgeUp) { '起来了 ✓' } else { '没起来 ✗' }))
Write-Output ("5173 网页：" + $(if ($webUp) { '起来了 ✓' } else { '没起来 ✗' }))

if ($bridgeUp) {
  try {
    $h = Invoke-RestMethod "http://127.0.0.1:8787/api/health" -TimeoutSec 5
    Write-Output ("  健康检查：" + $h.service + " / LLM=" + $h.llmEnabled)
  } catch { Write-Output "  健康检查失败" }
  try {
    $r = Invoke-WebRequest "http://127.0.0.1:8787/" -UseBasicParsing -TimeoutSec 5
    Write-Output ("  8787 根页面 HTTP " + $r.StatusCode + "（应该是提示页，不是 404）")
  } catch { Write-Output "  8787 根页面打不开" }
}
if ($webUp) {
  try {
    $h = Invoke-WebRequest "http://localhost:5173/" -UseBasicParsing -TimeoutSec 10
    Write-Output ("  网页首页 HTTP " + $h.StatusCode + "，" + $h.RawContentLength + " 字节")
  } catch { Write-Output "  网页首页打不开" }
}

Write-Output ''
Write-Output '=== 清理测试进程 ==='
foreach ($port in @(8787, 5173)) {
  $procId = Port-Pid $port
  if ($procId) { & taskkill /PID $procId /T /F 2>&1 | Out-Null }
}
Get-CimInstance Win32_Process -Filter "Name='cmd.exe' OR Name='node.exe'" |
  Where-Object { $_.CommandLine -like "*avatar-mocap*" -or $_.CommandLine -like "*run-bridge.cmd*" -or $_.CommandLine -like "*run-web.cmd*" } |
  ForEach-Object { & taskkill /PID $_.ProcessId /T /F 2>&1 | Out-Null }
Write-Output '已清理。'

