-- Opens terminal-markdown-render previews and keeps their scroll position in sync with Neovim windows.
-- Each preview listens on <state dir>/terminal-markdown-render/<pid>.sock and speaks JSON lines:
-- {"file"} names the file it shows, {"file", "line"} the source line at the top of a view of that file.
local M = {}

local uv = vim.uv
local DIRECTIONS = { "right", "left", "down", "up" }

local config = { cmd = nil, split = "right", sync = true }
-- conns: socket path -> { pipe, file, buffered }; tops: window -> top line last sent or applied
local state = { conns = {}, tops = {} }

local function notify(message)
  vim.notify("terminal-markdown-render: " .. message, vim.log.levels.ERROR)
end

local function socket_dir()
  local home = vim.env.XDG_STATE_HOME
  if not home or home == "" then home = vim.env.HOME .. "/.local/state" end
  return home .. "/terminal-markdown-render"
end

local function buf_file(buf)
  if not vim.api.nvim_buf_is_valid(buf) or vim.bo[buf].buftype ~= "" then return nil end
  local name = vim.api.nvim_buf_get_name(buf)
  return name ~= "" and uv.fs_realpath(name) or nil
end

-- Windows showing file, the current window first.
local function windows_showing(file)
  local current, wins = vim.api.nvim_get_current_win(), {}
  for _, win in ipairs(vim.api.nvim_list_wins()) do
    if buf_file(vim.api.nvim_win_get_buf(win)) == file then
      table.insert(wins, win == current and 1 or #wins + 1, win)
    end
  end
  return wins
end

local function send(conn, message)
  pcall(conn.pipe.write, conn.pipe, vim.json.encode(message) .. "\n")
end

-- <C-e> and <C-y> rather than winrestview({ topline }): Neovim undoes a topline that leaves the cursor off
-- screen, while these carry the cursor along. They leave the buffer and the mode alone, insert mode included.
local function scroll_to(win, line)
  vim.api.nvim_win_call(win, function()
    local delta = math.max(1, math.min(line, vim.api.nvim_buf_line_count(0))) - vim.fn.line("w0")
    if delta ~= 0 then vim.cmd("normal! " .. math.abs(delta) .. (delta > 0 and "\5" or "\25")) end
  end)
  state.tops[win] = vim.fn.line("w0", win)
end

local function on_message(conn, message)
  if type(message) ~= "table" or type(message.file) ~= "string" then return end
  if message.line == nil then
    -- A preview that opens or navigates jumps to where the editor is.
    conn.file = message.file
    local win = windows_showing(message.file)[1]
    if not win then return end
    state.tops[win] = vim.fn.line("w0", win)
    send(conn, { file = message.file, line = state.tops[win] })
  elseif type(message.line) == "number" then
    for _, win in ipairs(windows_showing(message.file)) do
      scroll_to(win, math.floor(message.line))
    end
  end
end

local function drop(path, conn)
  if state.conns[path] == conn then state.conns[path] = nil end
  if not conn.pipe:is_closing() then conn.pipe:close() end
end

local function on_data(path, conn, err, data)
  if err or not data then return drop(path, conn) end
  conn.buffered = conn.buffered .. data
  for line in conn.buffered:gmatch("([^\n]*)\n") do
    local ok, message = pcall(vim.json.decode, line)
    if ok then pcall(on_message, conn, message) end
  end
  conn.buffered = conn.buffered:match("[^\n]*$")
end

-- A socket left by a preview that was killed refuses the connection and is dropped.
local function connect(path)
  if state.conns[path] then return end
  local conn = { pipe = uv.new_pipe(false), buffered = "" }
  state.conns[path] = conn
  local ok = pcall(conn.pipe.connect, conn.pipe, path, vim.schedule_wrap(function(err)
    if err then return drop(path, conn) end
    conn.pipe:read_start(vim.schedule_wrap(function(read_err, data)
      on_data(path, conn, read_err, data)
    end))
  end))
  if not ok then drop(path, conn) end
end

local function scan()
  local dir = socket_dir()
  local handle = uv.fs_scandir(dir)
  local name = handle and uv.fs_scandir_next(handle)
  while name do
    if name:match("^%d+%.sock$") then connect(dir .. "/" .. name) end
    name = uv.fs_scandir_next(handle)
  end
end

-- Sends the top line of each window whose file a preview shows, when it moved since it was last sent or
-- applied. Lines applied from a preview are recorded in scroll_to, so they do not echo back.
local function sync_windows()
  for _, win in ipairs(vim.api.nvim_list_wins()) do
    local file, top = buf_file(vim.api.nvim_win_get_buf(win)), vim.fn.line("w0", win)
    if file and state.tops[win] ~= top then
      for _, conn in pairs(state.conns) do
        if conn.file == file then
          send(conn, { file = file, line = top })
          state.tops[win] = top
        end
      end
    end
  end
end

function M.start()
  if state.watcher or not config.sync then return end
  local dir = socket_dir()
  pcall(vim.fn.mkdir, dir, "p", tonumber("700", 8))
  state.watcher = uv.new_fs_event()
  if state.watcher then pcall(state.watcher.start, state.watcher, dir, {}, vim.schedule_wrap(scan)) end
  state.group = vim.api.nvim_create_augroup("terminal-markdown-render", { clear = true })
  vim.api.nvim_create_autocmd("WinScrolled", { group = state.group, callback = sync_windows })
  vim.api.nvim_create_autocmd("BufWinEnter", {
    group = state.group,
    callback = function()
      vim.schedule(sync_windows)
    end,
  })
  scan()
end

function M.stop()
  if state.watcher and not state.watcher:is_closing() then state.watcher:close() end
  if state.group then vim.api.nvim_del_augroup_by_id(state.group) end
  for path, conn in pairs(state.conns) do
    drop(path, conn)
  end
  state = { conns = {}, tops = {} }
end

function M.setup(opts)
  config = vim.tbl_extend("force", config, opts or {})
  if config.sync then M.start() else M.stop() end
end

function M.open(direction)
  direction = direction or config.split
  if not vim.tbl_contains(DIRECTIONS, direction) then
    return notify("split must be right, left, down or up, not " .. direction)
  end
  local file = buf_file(vim.api.nvim_get_current_buf())
  if not file then return notify("the current buffer has no file") end
  local cmd = config.cmd
    or (vim.fn.executable("terminal-markdown-render") == 1 and { "terminal-markdown-render" })
    or { "npx", "--yes", "terminal-markdown-render" }
  cmd = vim.list_extend(vim.deepcopy(cmd), { file, "--split", direction })
  local ok, err = pcall(vim.system, cmd, { detach = true, text = true }, vim.schedule_wrap(function(result)
    local stderr = vim.trim(result.stderr or "")
    if result.code ~= 0 then notify(stderr ~= "" and stderr or ("exited with code " .. result.code)) end
    scan()
  end))
  if not ok then notify(tostring(err)) end
end

return M
