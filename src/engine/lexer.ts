// The lexer worker's script: a global lex(code) that resolves with gpu-lexer's spans.
import { parse } from "gpu-lexer";
import { orCpu } from "./lexer-cpu";

// gpu-lexer asks for navigator.gpu on its first call.
Object.defineProperty(navigator, "gpu", { value: orCpu("gpu" in navigator ? navigator.gpu : undefined) });
Object.assign(globalThis, { lex: parse });
