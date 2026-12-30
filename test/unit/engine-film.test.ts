import { describe, expect, it } from "vitest";

import { filmOf } from "../../src/engine/film";
import { gif, png, webp } from "../native/films";
import type { Film } from "../native/films";

const three: Film = { width: 40, height: 30, ms: 70, frames: [[255, 0, 0], [0, 255, 0], [0, 0, 255]] };

describe.each([
  ["GIF", gif],
  ["APNG", png],
  ["WebP", webp],
])("filmOf a %s", (_format, encode) => {
  it("answers the shortest frame and the length of a round", () => {
    expect(filmOf(encode(three))).toEqual({ every: 70, loop: 210 });
  });

  it("answers null for one frame", () => {
    expect(filmOf(encode({ ...three, frames: three.frames.slice(0, 1) }))).toBeNull();
  });

  it("counts a frame of no time as browsers do", () => {
    expect(filmOf(encode({ ...three, ms: 0 }))).toEqual({ every: 100, loop: 300 });
  });

  it("ends on bytes cut off anywhere", () => {
    const bytes = encode(three);
    for (let length = 0; length < bytes.length; length++) filmOf(bytes.subarray(0, length));
  });
});

it("answers null for what is no image it knows", () => {
  for (const text of ["", "<svg xmlns='http://www.w3.org/2000/svg'/>", "\xff\xd8\xff\xe0 JFIF"]) {
    expect(filmOf(Buffer.from(text, "latin1"))).toBeNull();
  }
});
