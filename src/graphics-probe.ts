// Run as its own process by the CLI, on the same terminal. Exits 3 when the terminal answered
// that it cannot draw Kitty graphics, 4 when tmux blocks them, 0 otherwise, including when it
// could not tell.
import { checkTerminal, detect } from "@zenbu-labs/pixel/terminal";

export const NO_GRAPHICS_EXIT = 3;
export const NO_PASSTHROUGH_EXIT = 4;

if (require.main === module) {
  checkTerminal(detect()).then(
    ({ graphics, passthrough }) =>
      process.exit(!passthrough ? NO_PASSTHROUGH_EXIT : graphics === "unsupported" ? NO_GRAPHICS_EXIT : 0),
    () => process.exit(0),
  );
}
