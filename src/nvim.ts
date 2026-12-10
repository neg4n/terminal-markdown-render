import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

// Scrolls with <C-e> (\5) and <C-y> (\25) rather than winrestview({ topline }): Neovim undoes a topline
// that leaves the cursor off screen, while <C-e> and <C-y> carry the cursor along, minding wrap and scrolloff.
const SCROLL_LUA = `local path, line = ...
local uv = vim.uv or vim.loop
for _, win in ipairs(vim.api.nvim_list_wins()) do
  local buf = vim.api.nvim_win_get_buf(win)
  if uv.fs_realpath(vim.api.nvim_buf_get_name(buf)) == path then
    local top = math.max(1, math.min(line, vim.api.nvim_buf_line_count(buf)))
    vim.api.nvim_win_call(win, function()
      local delta = top - vim.fn.line("w0")
      if delta ~= 0 then vim.cmd("normal! " .. math.abs(delta) .. (delta > 0 and "\\5" or "\\25")) end
    end)
  end
end`;

const SOCKET = /^nvim\.\d+\.0$/;

type Packable = string | number | readonly Packable[];

// Scrolls every window of every running Neovim that shows file so line is its top line; instances without the
// file ignore the message. Missing files and stale sockets are normal, so every failure is ignored.
export function scrollNvim(file: string, line: number): void {
  try {
    const message = pack([2, "nvim_exec_lua", [SCROLL_LUA, [fs.realpathSync(file), line]]]);
    for (const socket of nvimSockets()) {
      net.connect(socket).on("error", () => {}).end(message);
    }
  } catch {}
}

// Neovim's stdpath("run"): $XDG_RUNTIME_DIR, or one random directory per instance under $TMPDIR/nvim.<user>.
function nvimSockets(): string[] {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (runtime) return socketsIn(runtime);
  const base = path.join(os.tmpdir(), `nvim.${os.userInfo().username}`);
  return entries(base)
    .filter((entry) => entry.isDirectory())
    .flatMap((entry) => socketsIn(path.join(base, entry.name)));
}

function socketsIn(dir: string): string[] {
  return entries(dir)
    .filter((entry) => entry.isSocket() && SOCKET.test(entry.name))
    .map((entry) => path.join(dir, entry.name));
}

function entries(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// msgpack for the few shapes the notification uses: short arrays, strings, non-negative integers.
function pack(value: Packable): Buffer {
  if (typeof value === "number") return packInteger(value);
  if (typeof value === "string") return packString(value);
  return Buffer.concat([Buffer.of(0x90 | value.length), ...value.map(pack)]);
}

function packInteger(value: number): Buffer {
  if (value < 0x80) return Buffer.of(value);
  if (value < 0x10000) return Buffer.of(0xcd, value >> 8, value & 0xff);
  const buffer = Buffer.alloc(5);
  buffer[0] = 0xce;
  buffer.writeUInt32BE(value, 1);
  return buffer;
}

function packString(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  const n = bytes.length;
  if (n < 32) return Buffer.concat([Buffer.of(0xa0 | n), bytes]);
  if (n < 0x100) return Buffer.concat([Buffer.of(0xd9, n), bytes]);
  return Buffer.concat([Buffer.of(0xda, n >> 8, n & 0xff), bytes]);
}
