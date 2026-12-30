# Fetches a newer pseudoconsole than Windows has, as terminals ship it, for the harness: `conpty.ps1 1.25 <folder>`.
param([string]$Which, [string]$Out)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$known = @{
  '1.25' = 'v1.25.3551.0/Microsoft.Windows.Console.ConPTY.1.25.261221001.nupkg', '96fed34fb8bc8b48eca8b092ca5a11ea39235938ad92827490a108877dcff237'
  '1.26' = 'v1.26.3552.0/Microsoft.Windows.Console.ConPTY.1.26.261221002-preview.nupkg', 'ff71cd345b07913466cea608682aa5202bd48e69d305c76ab83c899bfd4e585c'
}
$file, $sha256 = $known[$Which]
New-Item -ItemType Directory -Force $Out | Out-Null
$zip = Join-Path $Out 'conpty.zip'
Invoke-WebRequest -UseBasicParsing "https://github.com/microsoft/terminal/releases/download/$file" -OutFile $zip
$got = (Get-FileHash -Algorithm SHA256 $zip).Hash.ToLowerInvariant()
if ($got -ne $sha256) { throw "ConPTY $Which has the hash $got, not $sha256" }
Expand-Archive -Force $zip (Join-Path $Out 'package')
Copy-Item (Join-Path $Out 'package/runtimes/win-x64/native/conpty.dll') $Out
Copy-Item (Join-Path $Out 'package/build/native/runtimes/x64/OpenConsole.exe') $Out
