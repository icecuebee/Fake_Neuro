param([ValidateSet("G","Q","both","source")][string]$Voice="both")
$ErrorActionPreference="Stop"
$root=Join-Path $PSScriptRoot "../.tmp/voice-v2"
New-Item -ItemType Directory -Path $root -Force | Out-Null
$root=(Resolve-Path $root).Path
$env:MODELSCOPE_CACHE=Join-Path $root cache
$env:UV_HTTP_TIMEOUT="300"
$env:UV_CONCURRENT_DOWNLOADS="4"
$env:PYTHONUTF8="1"
function Invoke-VoiceSetup([string]$Program, [string[]]$Arguments) {
    & $Program @Arguments
    if($LASTEXITCODE -ne 0){throw "Failed to run $Program. Retry to reuse the cache."}
}
function Install-VoiceModel([string]$Repo){
    $folder=Join-Path $root ($Repo.Split('/')[1])
    $marker=Join-Path $folder ".ready"
    if(Test-Path $marker){return}
    $downloader=Join-Path $root "download/Scripts/modelscope.exe"
    if(!(Test-Path $downloader)){
        Invoke-VoiceSetup uv @("venv","--python","3.12","--allow-existing","$root/download")
        Invoke-VoiceSetup uv @("pip","install","--python","$root/download/Scripts/python.exe","modelscope","requests","setuptools")
    }
    Invoke-VoiceSetup $downloader @("download","--model",$Repo,"--local_dir",$folder)
    New-Item -ItemType File -Path $marker -Force | Out-Null
}
if($Voice -ne "Q"){
    $index=Join-Path $root "index"
    if(!(Test-Path "$index/pyproject.toml")){
        $index=Join-Path $root "index-tts-main"
        if(!(Test-Path "$index/pyproject.toml")){
            Invoke-VoiceSetup curl.exe @("-fLsS","--retry","3","https://codeload.github.com/index-tts/index-tts/zip/refs/heads/main","-o","$root/source.zip")
            Expand-Archive -LiteralPath "$root/source.zip" -DestinationPath $root -Force
        }
    }
    Push-Location $index
    try{ Invoke-VoiceSetup uv @("sync","--frozen","--no-dev") }finally{ Pop-Location }
    if($Voice -ne "source"){Invoke-VoiceSetup python @("$PSScriptRoot/deploy-index.py")}
}
if($Voice -in @("Q","both")){
    Invoke-VoiceSetup uv @("venv","--python","3.12","--allow-existing","$root/vox")
    Invoke-VoiceSetup uv @("pip","install","--python","$root/vox/Scripts/python.exe","voxcpm")
    Install-VoiceModel "OpenBMB/VoxCPM2"
}
