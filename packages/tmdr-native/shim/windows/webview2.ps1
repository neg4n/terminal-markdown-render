# Fetches the WebView2 SDK (headers and the static loader) into packages/tmdr-native/gen/webview2, which Git ignores.
# Pinned by version and by the hash of the package NuGet serves.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$version = '1.0.4443.33'
$sha256 = 'a570cb0767db31c525040c4f889aa32cedbd71ff92d5fc2e0e98b85f9530d44b'
$out = Join-Path $PSScriptRoot '..\..\gen\webview2'
$stamp = Join-Path $out "$version.txt"
if (Test-Path $stamp) { exit 0 }
New-Item -ItemType Directory -Force $out | Out-Null
$zip = Join-Path $out 'webview2.zip'
Invoke-WebRequest -UseBasicParsing "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg" -OutFile $zip
$got = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
if ($got -ne $sha256) { throw "the WebView2 SDK $version has the hash $got, not $sha256" }
Expand-Archive -Force $zip $out
Remove-Item $zip
Set-Content $stamp $sha256
