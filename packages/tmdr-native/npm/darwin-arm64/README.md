# terminal-markdown-render-darwin-arm64

The native renderer of [terminal-markdown-render](https://github.com/neg4n/terminal-markdown-render), an experiment. It is one binary that draws the page with macOS's own WebKit instead of Electron. It needs Apple silicon and macOS 15 or later.

You do not install this package yourself. terminal-markdown-render brings it along and runs it when you ask for it:

```sh
tmdr --renderer native README.md
```
