// On macOS pixel starts a helper that reads trackpad scrolls of the whole system, and guesses which belong to its pane.
// A scroll in another tab at the same place, or beside a pane whose window was moved, scrolls the page, and pixel takes
// back only scrolls of its own boxes, never of a web page. Without the helper the page scrolls by what the terminal
// reports. pixel keeps a value that is set, and ignores one that is no file. Import this before pixel.
process.env.NATIVE_SCROLL_HELPER ??= "off";
