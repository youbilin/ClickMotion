# A disposable hosted Windows runner is required. Installation registers cvcap:// for this user.
$ErrorActionPreference = 'Stop'
if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted' -or $env:RUNNER_OS -ne 'Windows') {
    throw 'Use a fresh GitHub-hosted Windows runner'
}
$tauri = 'apps/capture-studio/src-tauri'
$setup = @(Get-ChildItem "$tauri/target/release/bundle/nsis" -File -Filter '*.exe')
if ($setup.Count -ne 1) { throw 'Expected one installer' }
$install = Join-Path $env:RUNNER_TEMP 'ClickCapture'
if (Test-Path $install) { throw 'Expected a clean install directory' }
function Invoke-CaptureExecutable([string]$File, [string]$Arguments) {
    $process = Start-Process -FilePath $File -ArgumentList $Arguments -Wait -PassThru -WindowStyle Hidden
    if ($process.ExitCode -ne 0) { throw "$File exited with $($process.ExitCode)" }
}
Invoke-CaptureExecutable $setup[0].FullName "/S /D=$install"
try {
    foreach ($name in 'sherpa-onnx-c-api.dll','onnxruntime.dll','onnxruntime_providers_shared.dll') {
        if ((Get-FileHash "$install/$name").Hash -ne (Get-FileHash "$env:SHERPA_ONNX_LIB_DIR/$name").Hash) {
            throw "Wrong speech runtime $name"
        }
    }
    foreach ($item in (Get-ChildItem "$tauri/licenses" -File)) {
        if ((Get-FileHash "$install/licenses/$($item.Name)").Hash -ne (Get-FileHash $item).Hash) {
            throw "Missing or altered license $item"
        }
    }
    foreach ($item in 'THIRD_PARTY_NOTICES.md','resources/bin/SHA256SUMS') {
        if ((Get-FileHash "$install/$item").Hash -ne (Get-FileHash "$tauri/$item").Hash) {
            throw "Wrong installer payload for $item"
        }
    }
    node scripts/verify-capture-media.mjs $install
    if ($LASTEXITCODE -ne 0) { throw 'Installed media failed verification' }
    # Force the installed application to find the sidecar relative to its own executable.
    $env:CLICKVIDEO_FFMPEG_PATH = $null
    $env:Path = "$env:SystemRoot\System32;$env:SystemRoot"
    $env:CLICKCAPTURE_COMPOSITOR = 'cpu'
    Invoke-CaptureExecutable "$install/clickcapture.exe" '--smoke-test --skip-registry'
} finally {
    Invoke-CaptureExecutable "$install/uninstall.exe" '/S'
}
foreach ($item in 'clickcapture.exe','sherpa-onnx-c-api.dll','onnxruntime.dll','onnxruntime_providers_shared.dll','resources/bin/ffmpeg.exe') {
    if (Test-Path "$install/$item") { throw "Uninstall left $item behind" }
}
