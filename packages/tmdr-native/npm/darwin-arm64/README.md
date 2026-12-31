# tmdr-native-darwin-arm64

The native renderer of [terminal-markdown-render](https://github.com/neg4n/terminal-markdown-render) for Apple silicon Macs. It is one binary that draws the page with macOS's own WebKit instead of Electron. It needs macOS 15 or later. On an older macOS, terminal-markdown-render draws with Electron.

You do not install this package yourself. terminal-markdown-render brings it along and uses it by itself:

```sh
npm install -g terminal-markdown-render
tmdr README.md
```
