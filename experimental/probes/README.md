# WebKit probes for the native rewrite

Small programs that answered the questions in `packages/tmdr-native/DESIGN.md` section 1. Build one with:

```sh
clang -fobjc-arc -framework AppKit -framework WebKit -framework QuartzCore probe.m -o /tmp/probe && /tmp/probe
```

| Probe | Question |
|---|---|
| `gpu.m` | Does an offscreen WKWebView have WebGPU? (only in a secure context: a file URL or an https base URL) |
| `input.m` | Do synthesized clicks, wheel events and key presses reach a never-shown WKWebView? |
| `hover2.m` | Which public call sets `:hover`? (`otherMouseDragged:` and `mouseDragged:` with no button down) |
| `vis.m` | Is the page throttled in a never-shown window, and does a window that claims to be visible fix it? |
| `snap.m` | What do snapshots of a rect cost, and do rects outside a viewport-sized view render? |
| `shift.m` | Does a snapshot right after `scrollTo` show the new position, and are the shifted rows identical? |
| `scroll.m` | Does a snapshot right after `scrollWheel:` show the new position? (no) |
| `bridge.m` | Blocking (`prompt()`) and async calls between a hidden page and the host |
| `jsc.m` | Which web globals a bare JSContext lacks |
| `kitty_crop.py` | Does the terminal accept cropped placements, re-placement and frame edits? Run it in the terminal under test |
