import type { EventEmitter } from "node:events";

type Matrix = number[] & { 12: number; 13: number };

interface ScrollNode {
  id: number;
  transformId: number;
  toScreen: Matrix;
}

interface DrawnLayer {
  scrollNodeId: number;
  transformId: number;
  screenSpaceTransform: Matrix;
}

interface FrameMetadata {
  scrollTree?: ScrollNode[];
  drawnLayers?: DrawnLayer[];
}

interface PaintEvent {
  texture?: { textureInfo: { metadata?: FrameMetadata } };
  softwareFrame?: { frameInfo: { metadata?: FrameMetadata } };
}

// A GPU process that is lost and not brought back stops shared frames for good; dropping every bitmap then would
// freeze the pane.
const bitmapsBeforeFallback = 3;

// pixel's presenter takes a layer whose offset from its scroller changes for one that moves on its own and
// re-uploads the whole frame. A layer drawn in its scroller's transform cannot move against it, but Chromium
// re-bases its origin every ~1000 px of scrolling, so pin its translation to the scroller's.
export function anchorLayers({ scrollTree = [], drawnLayers = [] }: FrameMetadata): void {
  const nodes = new Map(scrollTree.map((node) => [node.id, node]));
  for (const layer of drawnLayers) {
    const node = nodes.get(layer.scrollNodeId);
    if (node === undefined || node.transformId < 0 || layer.transformId !== node.transformId) continue;
    layer.screenSpaceTransform[12] = node.toScreen[12];
    layer.screenSpaceTransform[13] = node.toScreen[13];
  }
}

// Takes over the paint listeners already on contents (pixel's presenter) so each frame reaches them anchored,
// and so the bitmap copy that software compositing also paints for a shared frame never reaches them: pixel
// would present it a second time, without scroll metadata, as a whole-frame upload.
export function tidyPaints(contents: EventEmitter): void {
  const listeners = contents.listeners("paint");
  contents.removeAllListeners("paint");
  let sharesFrames = false;
  let bitmapsInARow = 0;
  contents.on("paint", (event: PaintEvent, ...rest: unknown[]) => {
    const shared = event.texture?.textureInfo ?? event.softwareFrame?.frameInfo;
    if (shared === undefined) {
      bitmapsInARow += 1;
      if (sharesFrames && bitmapsInARow < bitmapsBeforeFallback) return;
    } else {
      sharesFrames = true;
      bitmapsInARow = 0;
      if (shared.metadata !== undefined) anchorLayers(shared.metadata);
    }
    for (const listener of listeners) Reflect.apply(listener, contents, [event, ...rest]);
  });
}
