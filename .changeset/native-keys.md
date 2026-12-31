---
"tmdr-native-darwin-arm64": patch
"tmdr-native-linux-x64": patch
---

`alt` with an arrow, a bracket, `_`, `O` or `P` no longer swallows or adds keys in terminals without the Kitty keyboard protocol, and the whole number pad works in those with it. A paste that is cut off no longer blocks the keyboard. `cmd+a` selects the page, and `alt+a` and `alt+c` select and copy where the terminal keeps `cmd` for itself.
