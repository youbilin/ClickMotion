# Stage the pinned x64 shared libraries independently of Cargo's build cache.
[CmdletBinding()]
param(
    [string]$Destination = (Join-Path ([IO.Path]::GetTempPath()) "clickcapture-sherpa"),
    [string]$Archive
)
$ErrorActionPreference = 'Stop'
if ([System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -ne 'X64') {
    throw "The pinned ClickCapture runtime archive is for Windows x64"
}
$stem = 'sherpa-onnx-v2.0.4-win-x64-shared-MT-Release-lib'
$sha256 = '895a0160132486804490370626028fc97eac9c2fa3fcf6284b838ebbe4d15050'
$folder = New-Item -ItemType Directory -Force -Path $Destination
if (!$Archive) {
    $Archive = Join-Path $folder.FullName "$stem.tar.bz2"
    $url = "https://github.com/k2-fsa/sherpa-onnx/releases/download/v2.0.4/$stem.tar.bz2"
    curl.exe --fail --silent --show-error --location --retry 3 --output $Archive $url
    if ($LASTEXITCODE -ne 0) { throw "Failed to download $stem" }
}
if ((Get-FileHash -LiteralPath $Archive -Algorithm SHA256).Hash -ne $sha256) {
    throw "SHA-256 mismatch for $stem"
}
tar.exe -xf $Archive -C $folder.FullName
if ($LASTEXITCODE -ne 0) { throw "Failed to extract $stem" }
$lib = Join-Path $folder.FullName "$stem/lib"
foreach ($file in 'sherpa-onnx-c-api.dll','sherpa-onnx-c-api.lib','onnxruntime.dll','onnxruntime.lib','onnxruntime_providers_shared.dll') {
    if (!(Test-Path -LiteralPath (Join-Path $lib $file) -PathType Leaf)) { throw "Missing runtime file $file" }
}
Write-Output $lib
