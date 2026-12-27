// gpu-lexer 0.0.7's model on the CPU. Its shader cuts the tokens into blocks of 32 and works on them in passes, so that a
// GPU can take them in parallel; here one walk over a text does the same arithmetic. The weights are the package's own.

// Numbers per token, in every layer but the last.
const WIDTH = 32;
const CLASSES = 9;
const GATES = 16;
const FEATURES = 176;
// A classified token's inputs: its own numbers, those the tree gives it, and the gates made of both.
const CONTEXT = 2 * WIDTH;
const INPUTS = CONTEXT + GATES;
// The tree's levels share the last set of weights from here on.
const LAST_LEVEL = 11;
// How far left and right of a token the first layer looks.
const REACH = 2;

// Where each layer's weights start.
const AT = {
  gates: 0,
  gateBias: 1024,
  features: 1040,
  featureBias: 15120,
  scanGate: 15296,
  classes: 16320,
  downKeep: 17904,
  near: 18288,
  downSelf: 18448,
  upLeft: 18832,
  upRight: 19216,
  downBiasRight: 19600,
  upRightPair: 19984,
  upBias: 20368,
  downSibling: 20752,
  downParentPair: 21136,
  downSelfPair: 21520,
  downParent: 21904,
  before: 22288,
  after: 22320,
  nearBias: 22352,
  downBiasLeft: 22384,
  upLeftPair: 22768,
  scanBias: 23152,
  downSiblingPair: 23184,
  forward: 23568,
  backward: 24592,
  scannedBias: 25616,
  embedding: 25648,
  scan: 49616,
  scanGateBias: 50640,
  classBias: 50672,
} as const;

const PLAIN_AND_SURE = 15 << 4;

export interface LexedText {
  weights: Float32Array;
  // Two words of features per token, as gpu-lexer's tokenizer packs them.
  tokens: Uint32Array;
  first: number;
  count: number;
}

// A byte per token: its class, and above it how sure the model is, in sixteenths less one.
export function classify({ weights, tokens, first, count }: LexedText): Uint8Array {
  const embedded = embed(weights, tokens.subarray(first * 2, (first + count) * 2));
  const shown = Uint8Array.from({ length: count }, (_, token) => (isSpace(tokens, first + token) ? 0 : 1));
  const own = scan(weights, lookAround(weights, embedded, shown));
  const context = tree(weights, own);
  return decide(weights, own, context, shown);
}

// Every index below is inside its array, which the compiler cannot know.
function at(values: Float32Array, index: number): number {
  return values[index] ?? 0;
}

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

// to[toAt...] += scale * from[fromAt...]
function add(to: Float32Array, toAt: number, from: Float32Array, fromAt: number, scale: number, length: number): void {
  for (let i = 0; i < length; i++) to[toAt + i] = at(to, toAt + i) + scale * at(from, fromAt + i);
}

function isSpace(tokens: Uint32Array, token: number): boolean {
  const kind = (tokens[token * 2] ?? 0) & 3;
  return kind === 1 || kind === 2;
}

// Each token is the sum of the rows its features name.
function embed(weights: Float32Array, tokens: Uint32Array): Float32Array {
  const count = tokens.length / 2;
  const out = new Float32Array(count * WIDTH);
  for (let token = 0; token < count; token++) {
    const a = tokens[token * 2] ?? 0;
    const b = tokens[token * 2 + 1] ?? 0;
    const row = (index: number): void => add(out, token * WIDTH, weights, AT.embedding + index * WIDTH, 1, WIDTH);
    const kind = a & 3;
    row(kind);
    row(4 + ((a >>> 2) & 7));
    row(12 + ((a >>> 5) & 127));
    row(140 + ((a >>> 12) & 127));
    if (kind === 0) {
      row(268 + ((a >>> 19) & 255));
      row(524 + ((b >>> 15) & 127));
    }
    for (let flag = 0; flag < 7; flag++) if ((b >>> flag) & 1) row(652 + flag);
    // Zero stands for none in these four.
    const pairs = [[658, (b >>> 7) & 15], [672, (b >>> 11) & 15], [686, (b >>> 22) & 31], [717, (b >>> 27) & 31]] as const;
    for (const [base, value] of pairs) if (value !== 0) row(base + value);
  }
  return out;
}

// Each token with its neighbours, and with the nearest tokens before and after it that are not space.
function lookAround(weights: Float32Array, embedded: Float32Array, shown: Uint8Array): Float32Array {
  const count = shown.length;
  const out = new Float32Array(embedded.length);
  const mix = (token: number, other: number, layer: number): void => {
    for (let i = 0; i < WIDTH; i++) {
      out[token * WIDTH + i] = at(out, token * WIDTH + i) + at(embedded, other * WIDTH + i) * at(weights, layer + i);
    }
  };
  for (let token = 0; token < count; token++) {
    add(out, token * WIDTH, weights, AT.nearBias, 1, WIDTH);
    const from = Math.max(0, token - REACH);
    const to = Math.min(count - 1, token + REACH);
    for (let other = from; other <= to; other++) mix(token, other, AT.near + (other - token + REACH) * WIDTH);
  }
  for (let token = 0, before = -1; token < count; token++) {
    if (before >= 0) mix(token, before, AT.before);
    if (shown[token]) before = token;
  }
  for (let token = count - 1, after = -1; token >= 0; token--) {
    if (after >= 0) mix(token, after, AT.after);
    if (shown[token]) after = token;
  }
  return out.map(Math.tanh);
}

// Runs over the text in both directions, each token keeping a share of what the previous one passed on.
function scan(weights: Float32Array, near: Float32Array): Float32Array {
  const count = near.length / WIDTH;
  const keep = new Float32Array(near.length);
  const take = new Float32Array(near.length);
  for (let token = 0; token < count; token++) {
    const start = token * WIDTH;
    add(take, start, weights, AT.scanBias, 1, WIDTH);
    add(keep, start, weights, AT.scanGateBias, 1, WIDTH);
    for (let i = 0; i < WIDTH; i++) {
      add(take, start, weights, AT.scan + i * WIDTH, at(near, start + i), WIDTH);
      add(keep, start, weights, AT.scanGate + i * WIDTH, at(near, start + i), WIDTH);
    }
    for (let i = start; i < start + WIDTH; i++) {
      const share = sigmoid(at(keep, i));
      keep[i] = share;
      take[i] = (1 - share) * Math.tanh(at(take, i));
    }
  }
  const out = near.slice();
  for (const { layer, from, step } of [
    { layer: AT.forward, from: 0, step: 1 },
    { layer: AT.backward, from: count - 1, step: -1 },
  ]) {
    const state = new Float32Array(WIDTH);
    for (let token = from; token >= 0 && token < count; token += step) {
      const start = token * WIDTH;
      for (let i = 0; i < WIDTH; i++) {
        state[i] = at(keep, start + i) * at(state, i) + at(take, start + i);
        add(out, start, weights, layer + i * WIDTH, at(state, i), WIDTH);
      }
    }
  }
  for (let token = 0; token < count; token++) add(out, token * WIDTH, weights, AT.scannedBias, 1, WIDTH);
  return out.map(Math.tanh);
}

// Joins neighbours into parents up to one root, then hands each parent's numbers back down to its two children. A node
// without a sibling is its own parent. Returns what the tokens get.
function tree(weights: Float32Array, own: Float32Array): Float32Array {
  const levels = [own];
  for (let below = own; below.length > WIDTH; levels.push(below)) below = join(weights, below, levels.length - 1);
  let above = levels.pop() ?? own;
  for (let level = levels.length - 1; level >= 0; level--) above = split(weights, above, levels[level] ?? own, level);
  return above;
}

// Each number also sees one other of its node: a different one per level.
function pairOf(level: number): number {
  return 1 << Math.min(level, 4);
}

function join(weights: Float32Array, below: Float32Array, level: number): Float32Array {
  const count = below.length / WIDTH;
  const above = new Float32Array(Math.ceil(count / 2) * WIDTH);
  const layer = Math.min(level, LAST_LEVEL) * WIDTH;
  const pair = pairOf(level);
  for (let node = 0; node * 2 < count; node++) {
    const left = node * 2 * WIDTH;
    const right = left + WIDTH;
    if (right === below.length) {
      above.set(below.subarray(left), node * WIDTH);
      break;
    }
    for (let i = 0; i < WIDTH; i++) {
      const w = layer + i;
      const joined = Math.tanh(
        at(below, left + i) * at(weights, AT.upLeft + w) +
          at(below, right + i) * at(weights, AT.upRight + w) +
          at(below, left + (i ^ pair)) * at(weights, AT.upLeftPair + w) +
          at(below, right + (i ^ pair)) * at(weights, AT.upRightPair + w) +
          at(weights, AT.upBias + w),
      );
      above[node * WIDTH + i] = (joined + at(below, (i < WIDTH / 2 ? left : right) + i)) / 2;
    }
  }
  return above;
}

function split(weights: Float32Array, above: Float32Array, below: Float32Array, level: number): Float32Array {
  const out = new Float32Array(below.length);
  const layer = Math.min(level, LAST_LEVEL) * WIDTH;
  const pair = pairOf(level);
  for (let start = 0; start < below.length; start += WIDTH) {
    const node = start / WIDTH;
    const parent = (node >> 1) * WIDTH;
    const sibling = (node ^ 1) * WIDTH;
    if (sibling >= below.length) {
      out.set(above.subarray(parent, parent + WIDTH), start);
      break;
    }
    const bias = node % 2 === 0 ? AT.downBiasLeft : AT.downBiasRight;
    for (let i = 0; i < WIDTH; i++) {
      const w = layer + i;
      const given = at(above, parent + i);
      const made = Math.tanh(
        given * at(weights, AT.downParent + w) +
          at(below, start + i) * at(weights, AT.downSelf + w) +
          at(below, sibling + i) * at(weights, AT.downSibling + w) +
          at(above, parent + (i ^ pair)) * at(weights, AT.downParentPair + w) +
          at(below, start + (i ^ pair)) * at(weights, AT.downSelfPair + w) +
          at(below, sibling + (i ^ pair)) * at(weights, AT.downSiblingPair + w) +
          at(weights, bias + w),
      );
      const share = sigmoid(at(weights, AT.downKeep + w));
      out[start + i] = given * share + made * (1 - share);
    }
  }
  return out;
}

function decide(weights: Float32Array, own: Float32Array, context: Float32Array, shown: Uint8Array): Uint8Array {
  const out = new Uint8Array(shown.length).fill(PLAIN_AND_SURE);
  const inputs = new Float32Array(INPUTS);
  const features = new Float32Array(FEATURES);
  const scores = new Float32Array(CLASSES);
  for (let token = 0; token < shown.length; token++) {
    if (!shown[token]) continue;
    const start = token * WIDTH;
    inputs.set(own.subarray(start, start + WIDTH));
    inputs.set(context.subarray(start, start + WIDTH), WIDTH);
    byFours(weights, AT.gates, AT.gateBias, inputs.subarray(0, CONTEXT), inputs.subarray(CONTEXT), sigmoid);
    byFours(weights, AT.features, AT.featureBias, inputs, features, Math.tanh);
    scores.fill(0);
    add(scores, 0, weights, AT.classBias, 1, CLASSES);
    for (let i = 0; i < FEATURES; i++) add(scores, 0, weights, AT.classes + i * CLASSES, at(features, i), CLASSES);
    const best = scores.reduce((top, score, index) => (score > at(scores, top) ? index : top), 0);
    const total = scores.reduce((sum, score) => sum + Math.exp(score - at(scores, best)), 0);
    out[token] = best | (Math.min(15, Math.floor(16 / total)) << 4);
  }
  return out;
}

// A full layer whose weights the shader reads four outputs at a time.
function byFours(
  weights: Float32Array,
  layer: number,
  bias: number,
  inputs: Float32Array,
  out: Float32Array,
  shape: (x: number) => number,
): void {
  for (let four = 0; four < out.length; four += 4) {
    let a = at(weights, bias + four);
    let b = at(weights, bias + four + 1);
    let c = at(weights, bias + four + 2);
    let d = at(weights, bias + four + 3);
    for (let i = 0, w = layer + four * inputs.length; i < inputs.length; i++, w += 4) {
      const input = at(inputs, i);
      a += input * at(weights, w);
      b += input * at(weights, w + 1);
      c += input * at(weights, w + 2);
      d += input * at(weights, w + 3);
    }
    out[four] = shape(a);
    out[four + 1] = shape(b);
    out[four + 2] = shape(c);
    out[four + 3] = shape(d);
  }
}
