import { crc32, deflateSync } from 'node:zlib';

// Animated images made here, byte by byte: every frame is one colour, shown for `ms`, and they play without end.

export type Colour = readonly [number, number, number];

export interface Film {
  readonly width: number;
  readonly height: number;
  readonly ms: number;
  readonly frames: readonly Colour[];
}

const u16le = (n: number) => [n & 255, (n >> 8) & 255];
const u24le = (n: number) => [...u16le(n), (n >> 16) & 255];
const u32be = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** Bits, the lowest first, as GIF and lossless WebP pack them. */
function packed(codes: readonly (readonly [value: number, bits: number])[]): number[] {
  const out: number[] = [];
  let at = 0;
  for (const [value, bits] of codes) {
    for (let bit = 0; bit < bits; bit++, at++) {
      out[at >> 3] = (out[at >> 3] ?? 0) | (((value >> bit) & 1) << (at & 7));
    }
  }
  return out;
}

export function gif({ width, height, ms, frames }: Film): Buffer {
  // A clear code before every two pixels, so that no code grows past three bits.
  const codes: [number, number][] = [];
  for (let pixel = 0; pixel < width * height; pixel++) {
    if (pixel % 2 === 0) codes.push([4, 3]);
    codes.push([0, 3]);
  }
  const data = packed([...codes, [5, 3]]);
  const blocks: number[] = [];
  for (let at = 0; at < data.length; at += 255) {
    const block = data.slice(at, at + 255);
    blocks.push(block.length, ...block);
  }
  const image = (colour: Colour) => [
    ...[0x21, 0xf9, 4, 0, ...u16le(ms / 10), 0, 0],
    ...[0x2c, 0, 0, 0, 0, ...u16le(width), ...u16le(height), 0x80, ...colour, 0, 0, 0],
    ...[2, ...blocks, 0],
  ];
  return Buffer.from([
    ...Buffer.from('GIF89a'),
    ...[...u16le(width), ...u16le(height), 0, 0, 0],
    ...[0x21, 0xff, 11, ...Buffer.from('NETSCAPE2.0'), 3, 1, 0, 0, 0],
    ...frames.flatMap(image),
    0x3b,
  ]);
}

export function png({ width, height, ms, frames }: Film): Buffer {
  const chunk = (type: string, data: readonly number[]) => {
    const body = Buffer.from([...Buffer.from(type), ...data]);
    return [...u32be(data.length), ...body, ...u32be(crc32(body))];
  };
  const pixels = (colour: Colour) => {
    const row = [0, ...Array.from({ length: width }, () => colour).flat()];
    return [...deflateSync(Buffer.from(Array.from({ length: height }, () => row).flat()))];
  };
  let sequence = 0;
  const control = () => chunk('fcTL', [...u32be(sequence++), ...u32be(width), ...u32be(height), ...u32be(0), ...u32be(0), ms >> 8, ms & 255, 3, 232, 0, 0]);
  const animated = frames.length > 1;
  return Buffer.from([
    ...[0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10],
    ...chunk('IHDR', [...u32be(width), ...u32be(height), 8, 2, 0, 0, 0]),
    ...(animated ? chunk('acTL', [...u32be(frames.length), ...u32be(0)]) : []),
    ...frames.flatMap((colour, i) => [
      ...(animated ? control() : []),
      ...(i === 0 ? chunk('IDAT', pixels(colour)) : chunk('fdAT', [...u32be(sequence++), ...pixels(colour)])),
    ]),
    ...chunk('IEND', []),
  ]);
}

export function webp({ width, height, ms, frames }: Film): Buffer {
  const chunk = (type: string, data: readonly number[]) => [
    ...Buffer.from(type),
    ...[...u16le(data.length & 0xffff), ...u16le(data.length >> 16)],
    ...data,
    ...(data.length % 2 === 1 ? [0] : []),
  ];
  // Five Huffman codes of one symbol each, which takes no bits: green, red, blue, alpha and the distance.
  const pixels = ([red, green, blue]: Colour) =>
    chunk('VP8L', [
      0x2f,
      ...packed([
        ...([[width - 1, 14], [height - 1, 14], [0, 1], [0, 3], [0, 3]] as const),
        ...[green, red, blue, 255, 0].flatMap((symbol) => [[1, 1], [0, 1], [1, 1], [symbol, 8]] as const),
      ]),
    ]);
  const animated = frames.length > 1;
  const chunks = [
    ...chunk('VP8X', [animated ? 2 : 0, 0, 0, 0, ...u24le(width - 1), ...u24le(height - 1)]),
    ...(animated ? chunk('ANIM', [0, 0, 0, 0, 0, 0]) : []),
    ...frames.flatMap((colour) =>
      animated
        ? chunk('ANMF', [...u24le(0), ...u24le(0), ...u24le(width - 1), ...u24le(height - 1), ...u24le(ms), 2, ...pixels(colour)])
        : pixels(colour),
    ),
  ];
  return Buffer.from([...chunk('RIFF', [...Buffer.from('WEBP'), ...chunks])]);
}
