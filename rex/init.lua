-- Shows Markdown files in a preview block of Rex, and adds an action that picks a file from the focused pane's folder.
-- `terminal-markdown-render --rex` draws the block, so the npm package has to be installed as well.
local M = {}

-- split -> how session.new_split names it
local SPLITS = {
  right = { "horizontal", "after" },
  left = { "horizontal", "before" },
  down = { "vertical", "after" },
  up = { "vertical", "before" },
}

local LIST_FILES = [[
git ls-files -zco --exclude-standard -- '*.md' '*.markdown' 2>/dev/null ||
  find . -maxdepth 3 -name node_modules -prune -o \( -name '*.md' -o -name '*.markdown' \) -print0]]
local MAX_FILES = 2000 -- rex.ui.pick takes no more

local config = { cmd = { "terminal-markdown-render" }, split = "right" }
local problem -- why there is no preview block, for whoever runs the action

-- Rex's server can run without the PATH that the user's shell sets up, and then finds neither the command nor Node.
local function shell_path()
  local shell = os.getenv("SHELL") or "/bin/sh"
  local result = rex.exec({ shell, "-lic", [[printf '\nTMDR_PATH=%s\n' "$PATH"]] }, { timeout = 5 })
  return result and result.stdout:match("\nTMDR_PATH=([^\n]+)") or os.getenv("PATH") or ""
end

local function find_program(name, path)
  if name:find("/", 1, true) then return name end
  for dir in path:gmatch("[^:]+") do
    local file = io.open(dir .. "/" .. name)
    if file then
      file:close()
      return dir .. "/" .. name
    end
  end
end

local function add_block()
  if type(rex.plugin) ~= "table" then return "this version of Rex has no preview blocks, 1.1.0-preview.4 has them" end
  local path = shell_path()
  local command = { find_program(config.cmd[1], path) }
  if not command[1] then
    return config.cmd[1] .. " is not on PATH. Install it with npm install -g terminal-markdown-render, then reload Rex's config"
  end
  for i = 2, #config.cmd do
    command[i] = config.cmd[i]
  end
  command[#command + 1] = "--rex"
  rex.plugin{ name = "tmdr", command = command, env = { PATH = path } }
end

-- Asks for one of the Markdown files in the focused terminal's folder. Returns nil when the list is closed.
local function pick_file()
  local process = rex.block.call("com.superlogical.terminal", "process", {})
  local dir = process and process.foreground and process.foreground.cwd
  if not dir then error("this pane has no folder to look for Markdown files in", 0) end

  local result = rex.exec({ "sh", "-c", LIST_FILES }, { cwd = dir, timeout = 5 })
  local files = {}
  for file in (result and result.stdout or ""):gmatch("[^%z]+") do
    if #files < MAX_FILES then files[#files + 1] = (file:gsub("^%./", "")) end
  end
  if #files == 0 then error("no Markdown files in " .. dir, 0) end

  local file, why = rex.ui.pick{ title = "Preview Markdown File", items = files }
  if file then return dir .. "/" .. file end
  if why ~= "cancelled" then error("Rex could not show the list of files: " .. why, 0) end
end

local function preview(ctx, args)
  if ctx.server then error("previews open only in sessions of this machine", 0) end
  if problem then error(problem, 0) end
  local split = args.split or config.split
  if not SPLITS[split] then error("split must be right, left, down or up, not " .. split, 0) end
  local path = args.path or pick_file()
  if not path then return end

  local direction, side = unpack(SPLITS[split])
  local _, err = rex.session.new_split{
    anchor_id = ctx.block_id,
    direction = direction,
    side = side,
    focus = true,
    layout = rex.layout.block{ flavor = "com.neg4n.tmdr.preview", options = { path = path } },
  }
  -- Rex knows no such block when the command could not run it, which is what a version from before --rex does.
  if err then error("no preview block: " .. err .. ". Update with npm install -g terminal-markdown-render@latest", 0) end
end

function M.setup(opts)
  for name, value in pairs(opts or {}) do
    config[name] = value
  end
  problem = add_block()
  if problem then rex.log("warn", "terminal-markdown-render: " .. problem) end
  rex.action{
    name = "terminal_markdown_render",
    title = "Preview Markdown File",
    description = "Opens a Markdown file from the focused pane's folder in a preview block.",
    keywords = "tmdr readme md",
    args = { path = "string?", split = "string?" },
    run = preview,
  }
end

return M
