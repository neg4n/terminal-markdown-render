import { beforeAll, expect, test } from "vitest";
import samples from "../fixtures/lexer-spans.json" with { type: "json" };
import { orCpu } from "../../src/engine/lexer-cpu";

// The samples hold the spans gpu-lexer 0.0.7 gives on a real GPU, in 32-bit floats. A new gpu-lexer has another model:
// record them again and compare its shader with lexer-model.ts.
type Lex = (code: string) => Promise<readonly { type: string; start: number; end: number }[]>;

let lex: Lex;

beforeAll(async () => {
  await import("../../src/engine/lexer");
  lex = (globalThis as unknown as { lex: Lex }).lex;
});

async function spans(code: string): Promise<(string | number)[][]> {
  return (await lex(code)).map(({ type, start, end }) => [type, start, end]);
}

test.each(samples)("without WebGPU, code $# gets the spans a GPU gives", async ({ code, spans: expected }) => {
  expect(await spans(code)).toEqual(expected);
});

test("codes lexed at once do not change each other's spans", async () => {
  const all = await Promise.all(samples.map(({ code }) => spans(code)));

  expect(all).toEqual(samples.map(({ spans: expected }) => expected));
});

test("a page with a GPU uses it", async () => {
  const adapter = {};

  expect(await orCpu({ requestAdapter: async () => adapter }).requestAdapter()).toBe(adapter);
});

test("a page whose GPU has no adapter uses the CPU", async () => {
  expect(await orCpu({ requestAdapter: async () => null }).requestAdapter()).toHaveProperty("requestDevice");
});
