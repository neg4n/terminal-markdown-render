import os from "node:os";

export type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

export const STOP_SIGNALS: readonly StopSignal[] = ["SIGINT", "SIGTERM", "SIGHUP"];

export type CloseReason =
  | { readonly kind: "signal"; readonly signal: StopSignal }
  | { readonly kind: "owner-gone" }
  | { readonly kind: "host-failing" };

// pixel stops its roots with 143 for SIGTERM and 129 for SIGHUP: 128 plus the signal number, as a shell reports it.
export function exitCodeFor(reason: CloseReason): number {
  switch (reason.kind) {
    case "signal":
      return 128 + os.constants.signals[reason.signal];
    case "owner-gone":
      return 0;
    case "host-failing":
      return 1;
  }
}
