# tmdr-native-linux-x64

The native renderer of [terminal-markdown-render](https://github.com/neg4n/terminal-markdown-render) for x64 Linux. It is one binary that draws the page with the system's WPE WebKit instead of Electron. It opens no window, so it works the same under Wayland, X11 and over SSH.

It needs an x64 Linux with WPE WebKit 2.54 or later and bubblewrap:

```sh
sudo pacman -S wpewebkit bubblewrap                          # Arch
sudo apt install libwpewebkit-2.0-1 libgles2 bubblewrap      # Debian unstable
```

You do not install this package yourself. terminal-markdown-render brings it along and uses it by itself:

```sh
npm install -g terminal-markdown-render
tmdr README.md
```

Without those system packages, terminal-markdown-render draws with Electron.
