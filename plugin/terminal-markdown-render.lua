if vim.g.loaded_terminal_markdown_render then
  return
end
vim.g.loaded_terminal_markdown_render = true

vim.api.nvim_create_user_command("TerminalMarkdownRender", function(args)
  require("terminal-markdown-render").open(args.fargs[1])
end, {
  nargs = "?",
  complete = function()
    return { "right", "left", "down", "up" }
  end,
  desc = "Preview the current Markdown file in a new terminal pane",
})

vim.schedule(function()
  require("terminal-markdown-render").start()
end)
