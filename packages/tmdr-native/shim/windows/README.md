# The Windows shim

`web.h` and `plat.h` on Windows, and a harness that drives them. No tmdr for Windows exists yet.

**Nothing here has run on Windows.** GitHub started no job for the workflow while this was written. A cross-compiler accepts the shim and the harness. MSVC has not seen them, and no compiler has seen `probe.cpp`. Expect to fix things on the first run.

| File | What it is |
| --- | --- |
| `web.cpp` | `web.h`: WebView2 |
| `plat.cpp` | `plat.h`: the console, files, watches, sockets, processes |
| `loop.cpp` | the one loop, `web_wait` |
| `harness.cpp` | the checks |
| `probe.cpp` | throwaway: times each way to a page's pixels, to confirm or replace `Page.captureScreenshot` in `web.cpp` |
| `build.cmd` | builds all of it with MSVC |
| `webview2.ps1`, `conpty.ps1` | fetch the WebView2 SDK and newer pseudoconsoles, pinned by version and hash |

## What the machine needs

- Windows 11 or Windows Server 2022 or later, x64.
- Git.
- Visual Studio 2022 Build Tools with "Desktop development with C++" (MSVC and a Windows SDK).
- The WebView2 runtime 120 or later. Windows 11 has it. The SDK is not something to install: `build.cmd` fetches it into `packages\tmdr-native\gen\webview2`.
- Node, pnpm and Rust are not needed for the harness.

In an administrator's PowerShell:

```powershell
winget install --id Git.Git -e
winget install --id Microsoft.EdgeWebView2Runtime -e
winget install --id Microsoft.VisualStudio.2022.BuildTools -e --override "--quiet --wait --norestart --add Microsoft.VisualStudio.Workload.VCTools --includeRecommended"
```

## Build

In PowerShell. `build.cmd` finds Visual Studio itself, so no developer prompt is needed.

```powershell
git clone --branch native-windows https://github.com/neg4n/terminal-markdown-render.git
cd terminal-markdown-render
packages\tmdr-native\shim\windows\build.cmd probe
```

`harness.exe` and `probe.exe` are then in `packages\tmdr-native\build\windows`. Without `probe` it builds the harness only.

## Run

```powershell
$h = "$PWD\packages\tmdr-native\build\windows\harness.exe"
mkdir pictures

& $h plat                      # files, watches, sockets, processes, shared memory
& $h web "$PWD\pictures"       # WebView2; look at page.png and dark.png after it
& $h console                   # the console, in Windows' own pseudoconsole

packages\tmdr-native\shim\windows\conpty.ps1 1.25 "$PWD\conpty\1.25"
& $h console "$PWD\conpty\1.25\conpty.dll"
packages\tmdr-native\shim\windows\conpty.ps1 1.26 "$PWD\conpty\1.26"
& $h console "$PWD\conpty\1.26\conpty.dll"

packages\tmdr-native\build\windows\probe.exe
```

Each check prints `ok` or `FAIL`. The last line counts the failures, and the exit code is 0 without any. The `info` line of `console` says whether that pseudoconsole lets a Kitty graphics answer through.

If scripts are blocked, start them with `powershell -ExecutionPolicy Bypass -File`.

## Over SSH

`plat` and `console` are expected to work over SSH. An SSH session is a service's: it has no desktop, and Microsoft does not support WebView2 in services. So run `web` and `probe` there once to learn what happens, then again on the desktop. That needs the same account signed in, at the screen or with Remote Desktop. From SSH, in the repository's folder:

```powershell
$cmd = "cd /d $PWD && packages\tmdr-native\build\windows\harness.exe web $PWD\pictures > web.log 2>&1"
Set-Content run-web.cmd $cmd
schtasks /create /tn tmdr-harness /tr "$PWD\run-web.cmd" /sc once /st 23:59 /it /f
schtasks /run /tn tmdr-harness
Start-Sleep 60; Get-Content web.log
schtasks /delete /tn tmdr-harness /f
```

The folder's path must have no spaces for this. Over SSH, `plat` leaves out the clipboard: `win_has_desktop` answers no when `SSH_CONNECTION` is set.
