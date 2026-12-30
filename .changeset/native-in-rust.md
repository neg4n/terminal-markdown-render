---
"tmdr-native-darwin-arm64": patch
---

The native renderer is now written in Rust. It draws and behaves as before. When it crashes, also from a stack overflow, it gives the terminal back and says why.
