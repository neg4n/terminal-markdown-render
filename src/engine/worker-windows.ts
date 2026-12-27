// The hidden windows of the engine: worker views of the runtime, opened on a secure origin with the embedded script of
// their kind already evaluated (packages/tmdr-native/gen/lexer.js or mermaid.min.js).
import type { OpenedWindow, ScriptRunner, WindowPort } from "../hidden-window";
import type { Native } from "./native";
import type { WorkerKind } from "./protocol";

// What each kind's page must answer before its first call: gpu-lexer has no ready signal, so a one-character lex sets
// up its pipeline; Mermaid must have loaded.
const READY: Record<WorkerKind, { script: string; failure: string }> = {
  lexer: { script: `lex("x").then(() => true)`, failure: "gpu-lexer did not lex" },
  mermaid: { script: `typeof mermaid === "object"`, failure: "the Mermaid bundle did not load" },
};

let nextId = 0;

export function workerWindow(port: () => Native, kind: WorkerKind): WindowPort {
  return {
    open(): OpenedWindow {
      const native = port();
      const id = (nextId += 1);
      let gone = false;
      let closed = false;
      // A worker whose process died fails every later call, so the hidden window discards it and opens another.
      const stopWatching = native.on("worker.gone", (event) => {
        if (event.id === id) gone = true;
      });
      const runner: ScriptRunner = {
        run: (script) =>
          gone ? Promise.reject(new Error(`the ${kind} worker is gone`)) : native.call("worker.eval", id, script),
      };
      const ready = native
        .call("worker.open", id, kind)
        .then(() => runner.run(READY[kind].script))
        .then((answer) => {
          if (answer !== true) throw new Error(READY[kind].failure);
          return runner;
        });
      return {
        ready,
        close() {
          if (closed) return;
          closed = true;
          stopWatching();
          native.call("worker.close", id).catch(() => {});
        },
      };
    },
  };
}
