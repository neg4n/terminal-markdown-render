---
"tmdr-native-darwin-arm64": patch
---

`--split` works in more terminals. In kitty without a `listen_on` socket it no longer waits 8 seconds and fails: it opens the pane, or says how to turn remote control on. `--size` now gives the preview the share you asked for in WezTerm, in kitty for left and up, and in herdr for right and down. In kitty the pane opens next to the one that ran the command, also when another one has the focus.
