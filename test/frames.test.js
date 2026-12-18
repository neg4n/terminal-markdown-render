const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");

const { anchorLayers, tidyPaints } = require("../dist/frames.js");

function matrix(x, y) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 0, 1];
}

function frameMetadata() {
  return {
    scrollTree: [
      { id: 1, transformId: 4, toScreen: matrix(0, -2400) },
      { id: 2, transformId: -1, toScreen: matrix(0, 0) },
    ],
    drawnLayers: [
      { layerId: 10, scrollNodeId: 1, transformId: 4, screenSpaceTransform: matrix(0, -1400), rect: { x: 0, y: 1000, width: 800, height: 600 } },
      { layerId: 11, scrollNodeId: 1, transformId: 7, screenSpaceTransform: matrix(0, 120), rect: { x: 0, y: 0, width: 800, height: 40 } },
      { layerId: 12, scrollNodeId: 2, transformId: -1, screenSpaceTransform: matrix(5, 6), rect: { x: 0, y: 0, width: 10, height: 10 } },
      { layerId: 13, scrollNodeId: 9, transformId: 4, screenSpaceTransform: matrix(7, 8), rect: { x: 0, y: 0, width: 10, height: 10 } },
    ],
  };
}

function layer(metadata, layerId) {
  return metadata.drawnLayers.find((drawn) => drawn.layerId === layerId);
}

test("a layer drawn in its scroller's transform takes the scroller's translation", () => {
  const metadata = frameMetadata();
  anchorLayers(metadata);
  assert.deepEqual(layer(metadata, 10).screenSpaceTransform, matrix(0, -2400));
});

test("a layer's rect stays as it was", () => {
  const metadata = frameMetadata();
  anchorLayers(metadata);
  assert.deepEqual(layer(metadata, 10).rect, { x: 0, y: 1000, width: 800, height: 600 });
});

test("layers with their own transform, a missing scroller or a scroller without a transform are left alone", () => {
  const metadata = frameMetadata();
  anchorLayers(metadata);
  assert.deepEqual(layer(metadata, 11).screenSpaceTransform, matrix(0, 120));
  assert.deepEqual(layer(metadata, 12).screenSpaceTransform, matrix(5, 6));
  assert.deepEqual(layer(metadata, 13).screenSpaceTransform, matrix(7, 8));
});

test("metadata without a scroll tree or drawn layers is accepted", () => {
  assert.doesNotThrow(() => anchorLayers({}));
  assert.doesNotThrow(() => anchorLayers({ scrollTree: frameMetadata().scrollTree }));
  const onlyLayers = { drawnLayers: frameMetadata().drawnLayers };
  anchorLayers(onlyLayers);
  assert.deepEqual(layer(onlyLayers, 10).screenSpaceTransform, matrix(0, -1400));
});

const dirty = { x: 0, y: 0, width: 800, height: 600 };
const image = { bitmap: true };
const textureFrame = (metadata) => ({ texture: { textureInfo: { metadata } } });
const softwareFrame = (metadata) => ({ softwareFrame: { frameInfo: { metadata } } });

function presenter(contents) {
  const seen = [];
  contents.on("paint", (event, rect, bitmap) => {
    const metadata = event.texture?.textureInfo.metadata ?? event.softwareFrame?.frameInfo.metadata;
    seen.push({ event, rect, bitmap, json: metadata && JSON.stringify(metadata) });
  });
  return seen;
}

test("listeners registered before see each layer anchored when the frame arrives", () => {
  for (const frame of [textureFrame, softwareFrame]) {
    const contents = new EventEmitter();
    const seen = presenter(contents);
    tidyPaints(contents);
    const metadata = frameMetadata();
    const event = frame(metadata);
    contents.emit("paint", event, dirty, image);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].event, event);
    assert.equal(seen[0].rect, dirty);
    assert.equal(seen[0].bitmap, image);
    assert.deepEqual(JSON.parse(seen[0].json).drawnLayers[0].screenSpaceTransform, matrix(0, -2400));
  }
});

test("listeners registered before are still called in their order", () => {
  const contents = new EventEmitter();
  const calls = [];
  contents.on("paint", (_event, rect) => calls.push(["first", rect]));
  contents.on("paint", (_event, rect) => calls.push(["second", rect]));
  tidyPaints(contents);
  contents.emit("paint", {}, dirty, image);
  assert.deepEqual(calls, [
    ["first", dirty],
    ["second", dirty],
  ]);
});

test("bitmap paints pass until the first shared frame and are dropped after it", () => {
  for (const frame of [textureFrame, softwareFrame]) {
    const contents = new EventEmitter();
    const seen = presenter(contents);
    tidyPaints(contents);
    contents.emit("paint", {}, dirty, image);
    contents.emit("paint", {}, dirty, image);
    assert.equal(seen.length, 2);
    contents.emit("paint", frame(frameMetadata()), dirty, image);
    contents.emit("paint", {}, dirty, image);
    assert.equal(seen.length, 3);
    contents.emit("paint", frame(frameMetadata()), dirty, image);
    assert.equal(seen.length, 4);
  }
});

test("a shared frame without metadata arrays still reaches the listeners", () => {
  const contents = new EventEmitter();
  const seen = presenter(contents);
  tidyPaints(contents);
  contents.emit("paint", textureFrame({}), dirty, image);
  assert.equal(seen.length, 1);
});

test("a listener added afterwards still receives paints", () => {
  const contents = new EventEmitter();
  tidyPaints(contents);
  const seen = presenter(contents);
  contents.emit("paint", softwareFrame(frameMetadata()), dirty, image);
  assert.equal(seen.length, 1);
});

test("a shared frame whose metadata is missing reaches the listeners untouched and still counts as shared", () => {
  for (const frame of [textureFrame, softwareFrame]) {
    const contents = new EventEmitter();
    const seen = presenter(contents);
    tidyPaints(contents);
    const event = frame(undefined);
    contents.emit("paint", event, dirty, image);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].event, event);
    contents.emit("paint", {}, dirty, image);
    assert.equal(seen.length, 1);
  }
});

test("bitmap paints alternating with shared frames never reach the listeners", () => {
  const contents = new EventEmitter();
  const seen = presenter(contents);
  tidyPaints(contents);
  for (let round = 0; round < 5; round += 1) {
    contents.emit("paint", {}, dirty, image);
    contents.emit("paint", textureFrame(frameMetadata()), dirty, image);
  }
  assert.equal(seen.filter((paint) => paint.json === undefined).length, 1);
  assert.equal(seen.length, 6);
});

test("once frames stop being shared, bitmap paints pass again from the third in a row until the next shared frame", () => {
  const contents = new EventEmitter();
  const seen = presenter(contents);
  tidyPaints(contents);
  contents.emit("paint", textureFrame(frameMetadata()), dirty, image);
  contents.emit("paint", {}, dirty, image);
  contents.emit("paint", {}, dirty, image);
  assert.equal(seen.length, 1);
  contents.emit("paint", {}, dirty, image);
  contents.emit("paint", {}, dirty, image);
  assert.equal(seen.length, 3);
  contents.emit("paint", textureFrame(frameMetadata()), dirty, image);
  contents.emit("paint", {}, dirty, image);
  assert.equal(seen.length, 4);
});
