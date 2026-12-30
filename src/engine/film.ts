// How an animated image plays, from its bytes. Null for an image of one frame and for any format but GIF, PNG and WebP.
// Like pageNative it is stringified into the page script, so it refers to nothing outside its own body.

export interface Film {
  // The shortest time a frame shows, and one round of all frames, in milliseconds.
  every: number;
  loop: number;
}

export function filmOf(bytes: Uint8Array): Film | null {
  const at = (i: number): number => bytes[i] ?? 0;
  const tag = (i: number): string => String.fromCharCode(...bytes.subarray(i, i + 4));
  const u16le = (i: number): number => at(i) | (at(i + 1) << 8);
  const u32be = (i: number): number => ((at(i) << 24) | (at(i + 1) << 16) | (at(i + 2) << 8) | at(i + 3)) >>> 0;

  // How long each frame shows. Browsers show one of 10 ms or less for 100 ms.
  const times: number[] = [];
  const frame = (ms: number): number => times.push(ms > 10 ? ms : 100);

  function readGif(): void {
    const table = (flags: number): number => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
    let ms = 0;
    let i = 13 + table(at(10));
    while (i < bytes.length) {
      const kind = at(i);
      if (kind === 0x21) {
        if (at(i + 1) === 0xf9) ms = u16le(i + 4) * 10;
        i += 2;
      } else if (kind === 0x2c) {
        frame(ms);
        ms = 0;
        i += 11 + table(at(i + 9));
      } else {
        return;
      }
      // The blocks of the image or the extension, up to an empty one.
      while (at(i) > 0) i += at(i) + 1;
      i += 1;
    }
  }

  function readPng(): void {
    for (let i = 8; i < bytes.length; i += 12 + u32be(i)) {
      const kind = tag(i + 4);
      if (kind === "fcTL") frame((((at(i + 28) << 8) | at(i + 29)) * 1000) / ((at(i + 30) << 8) | at(i + 31) || 100));
      // An animated PNG says so before its pixels.
      if (kind === "IDAT" && times.length === 0) return;
    }
  }

  function readWebp(): void {
    for (let i = 12; i < bytes.length; ) {
      if (tag(i) === "ANMF") frame(u16le(i + 20) | (at(i + 22) << 16));
      const length = u16le(i + 4) + u16le(i + 6) * 65536;
      i += 8 + length + (length % 2);
    }
  }

  if (tag(0) === "GIF8") readGif();
  else if (tag(0) === "\x89PNG") readPng();
  else if (tag(0) === "RIFF" && tag(8) === "WEBP") readWebp();
  if (times.length < 2) return null;
  return { every: times.reduce((a, b) => Math.min(a, b)), loop: times.reduce((a, b) => a + b) };
}
