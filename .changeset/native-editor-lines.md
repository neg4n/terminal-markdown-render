---
"tmdr-native-darwin-arm64": patch
"tmdr-native-linux-x64": patch
---

An editor that sends a line over 64 KiB is always disconnected, as with the Chromium renderer. A split in Ghostty on macOS leaves no temporary folder behind when its script fails.
