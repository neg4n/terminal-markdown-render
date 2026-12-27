// The part of WebGPU that gpu-lexer 0.0.7 uses, for a page without it: WPE WebKit has none. gpu-lexer still splits the
// code, uploads its weights and reads the spans; only its shader's work happens here, in lexer-model.ts.
import { classify } from "./lexer-model";

// Its shader has seven entry points. The last writes the answer, so all the work is done there.
const LAST_ENTRY = "g";
const BINDING = { tokens: 0, classes: 1, range: 2, texts: 3, weights: 4, blocks: 9 } as const;
const TEXT_WORDS = 6;
const BLOCK_WORDS = 4;
const MAX_BYTES = 2 ** 30;

type Command = () => void;

interface Pipeline {
  entryPoint: string;
  getBindGroupLayout(): null;
}

interface Entry {
  binding: number;
  resource: { buffer: CpuBuffer };
}

// gpu itself where it has an adapter, and this file's device where it does not.
export function orCpu(gpu: unknown): { requestAdapter(): Promise<unknown> } {
  return { requestAdapter: async () => (hasAdapters(gpu) ? await gpu.requestAdapter() : null) ?? cpuAdapter() };
}

function hasAdapters(gpu: unknown): gpu is { requestAdapter(): Promise<unknown> } {
  return typeof gpu === "object" && gpu !== null && "requestAdapter" in gpu && typeof gpu.requestAdapter === "function";
}

const limits = { maxBufferSize: MAX_BYTES, maxStorageBufferBindingSize: MAX_BYTES };

function cpuAdapter() {
  return { features: new Set<string>(), limits, requestDevice: async () => cpuDevice() };
}

function cpuDevice() {
  return {
    features: new Set<string>(),
    limits,
    queue: {
      writeBuffer: (to: CpuBuffer, offset: number, data: Uint32Array | Float32Array) =>
        to.bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), offset),
      submit: (batches: readonly (readonly Command[])[]) => {
        for (const command of batches.flat()) command();
      },
    },
    createShaderModule: () => null,
    createComputePipelineAsync: async ({ compute }: { compute: { entryPoint: string } }): Promise<Pipeline> => ({
      entryPoint: compute.entryPoint,
      getBindGroupLayout: () => null,
    }),
    createBuffer: ({ size }: { size: number }) => new CpuBuffer(size),
    createBindGroup: ({ entries }: { entries: readonly Entry[] }) => entries,
    createCommandEncoder: () => new CpuEncoder(),
  };
}

class CpuBuffer {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mapState = "unmapped";

  constructor(readonly size: number) {
    this.bytes = new Uint8Array(size);
  }

  words(): Uint32Array {
    return new Uint32Array(this.bytes.buffer);
  }

  mapAsync(): Promise<void> {
    return Promise.resolve();
  }

  getMappedRange(): ArrayBuffer {
    return this.bytes.buffer;
  }

  unmap(): void {}

  destroy(): void {}
}

class CpuEncoder {
  private readonly commands: Command[] = [];
  private pipeline: Pipeline | null = null;
  private bound: readonly Entry[] = [];

  clearBuffer(buffer: CpuBuffer, offset: number, size: number): void {
    this.commands.push(() => buffer.bytes.fill(0, offset, offset + size));
  }

  copyBufferToBuffer(from: CpuBuffer, fromOffset: number, to: CpuBuffer, toOffset: number, size: number): void {
    this.commands.push(() => to.bytes.set(from.bytes.subarray(fromOffset, fromOffset + size), toOffset));
  }

  beginComputePass(): this {
    return this;
  }

  setPipeline(pipeline: Pipeline): void {
    this.pipeline = pipeline;
  }

  setBindGroup(_index: number, entries: readonly Entry[]): void {
    this.bound = entries;
  }

  dispatchWorkgroups(x: number, y: number): void {
    if (this.pipeline?.entryPoint !== LAST_ENTRY) return;
    const bound = new Map(this.bound.map(({ binding, resource }) => [binding, resource.buffer]));
    this.commands.push(() => classifyBlocks(bound, x * y));
  }

  end(): void {}

  finish(): readonly Command[] {
    return this.commands;
  }
}

// Classifies the tokens of the next `most` blocks. A block is up to 32 tokens of one text.
function classifyBlocks(bound: ReadonlyMap<number, CpuBuffer>, most: number): void {
  const buffer = (binding: number): CpuBuffer => {
    const found = bound.get(binding);
    if (!found) throw new Error(`gpu-lexer bound no buffer ${binding}`);
    return found;
  };
  const tokens = buffer(BINDING.tokens).words();
  const classes = buffer(BINDING.classes).bytes;
  const texts = buffer(BINDING.texts).words();
  const blocks = buffer(BINDING.blocks).words();
  const weights = new Float32Array(buffer(BINDING.weights).bytes.buffer);
  const [, firstBlock = 0, blockCount = 0] = buffer(BINDING.range).words();
  const endBlock = Math.min(blockCount, firstBlock + most);
  let text = -1;
  let first = 0;
  let answer: Uint8Array = new Uint8Array();
  for (let block = firstBlock; block < endBlock; block++) {
    const [start = 0, count = 0, of = 0] = blocks.subarray(block * BLOCK_WORDS);
    if (of !== text) {
      text = of;
      const [textStart = 0, textCount = 0] = texts.subarray(of * TEXT_WORDS);
      first = textStart;
      answer = classify({ weights, tokens, first, count: textCount });
    }
    classes.set(answer.subarray(start - first, start - first + count), start);
  }
}
