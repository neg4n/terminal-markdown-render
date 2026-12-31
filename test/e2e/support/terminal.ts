import zlib from 'node:zlib';

// A terminal the test owns. pixel writes to it what it would write to a real one: startup queries, Kitty graphics
// frames, the window title, and the reset on exit. It answers the queries the same way every run, and turns key names
// into the bytes a terminal sends for them.

export type Background = 'dark' | 'light' | 'grey';
export type Keyboard = 'kitty' | 'legacy';

export interface TerminalSetup {
  readonly background: Background;
  readonly keyboard: Keyboard;
  readonly cols: number;
  readonly rows: number;
}

export const DEFAULT_SETUP: TerminalSetup = { background: 'dark', keyboard: 'kitty', cols: 100, rows: 40 };

// Every cell is 10 by 20 pixels, so the pixel size follows from the cell size.
export const CELL = { width: 10, height: 20 } as const;

export interface Frame {
  readonly width: number;
  readonly height: number;
  /** The RGBA of one pixel. */
  pixel(x: number, y: number): readonly [number, number, number, number];
  /** The RGBA of every pixel, row by row. */
  readonly rgba: Buffer;
}

// A dark terminal with xterm's colours, a light one with GitHub Light's, and a dark one whose palette is only greys,
// as in Rex's Silver Point Dark theme.
const COLOURS = {
  dark: {
    fg: 'e6/ed/f3',
    bg: '0d/11/17',
    palette: [
      '00/00/00', 'cd/00/00', '00/cd/00', 'cd/cd/00', '00/00/ee', 'cd/00/cd', '00/cd/cd', 'e5/e5/e5',
      '7f/7f/7f', 'ff/00/00', '00/ff/00', 'ff/ff/00', '5c/5c/ff', 'ff/00/ff', '00/ff/ff', 'ff/ff/ff',
    ],
  },
  light: {
    fg: '1f/23/28',
    bg: 'ff/ff/ff',
    palette: [
      '24/29/2f', 'cf/22/2e', '11/63/29', '4d/2d/00', '09/69/da', '82/50/df', '1b/7c/83', '6e/77/81',
      '57/60/6a', 'a4/0e/26', '1a/7f/37', '63/3c/01', '21/8b/ff', 'a4/75/f9', '31/92/aa', '8c/95/9f',
    ],
  },
  grey: {
    fg: 'b4/b4/b4',
    bg: '13/13/13',
    palette: [
      '1a/1a/1a', 'b4/b4/b4', '70/70/70', 'b4/b4/b4', '70/70/70', 'b4/b4/b4', '70/70/70', 'b4/b4/b4',
      '70/70/70', 'f4/f4/f4', 'b4/b4/b4', 'f4/f4/f4', 'b4/b4/b4', 'f4/f4/f4', 'b4/b4/b4', 'f4/f4/f4',
    ],
  },
} as const;

const ARROWS: Record<string, string> = { up: 'A', down: 'B', right: 'C', left: 'D' };
const NAMED: Record<string, number> = { enter: 13, tab: 9, escape: 27, backspace: 127, space: 32 };

interface Image {
  readonly width: number;
  readonly height: number;
  readonly compressed: boolean;
  readonly payload: string[];
  /** The control keys of the first chunk, which say what to do once the image is whole. */
  readonly keys: ReadonlyMap<string, string>;
  decoded?: Buffer;
}

/** A rectangle of an image and where on the screen it shows, all in pixels. */
interface Placement {
  readonly image: Image;
  readonly sourceX: number;
  readonly sourceY: number;
  readonly width: number;
  readonly height: number;
  readonly x: number;
  readonly y: number;
  // Stacking: higher draws over lower; equal keeps the order placed.
  readonly z: number;
}

/** How the terminal reaches the app. */
export interface Connection {
  readonly setup: TerminalSetup;
  /** Writes bytes to the app. */
  send(bytes: string): void;
  /** The app's exit code once it exited. */
  exitCode(): number | undefined;
  /** Tells the app's terminal device of a new size, when it has one. */
  resize?(cols: number, rows: number): void;
  /** Sends a signal to the process the terminal runs, when the test started it. */
  signal?(name: NodeJS.Signals): void;
  /**
   * Draws the screen from the images and their placements, as a terminal does, instead of taking the last upload for
   * the frame: for an app that uploads parts of a frame and moves them. A frame is then what a synchronized update
   * leaves on the screen, and the terminal also answers device status reports.
   */
  readonly composes?: boolean;
  /**
   * Plays the terminal outside tmux for an app that draws with Kitty's Unicode placeholders: graphics commands come
   * wrapped in tmux's passthrough (`ESC P tmux; ... ESC \\`, every ESC doubled), images are transmitted with a
   * virtual placement (U=1), and the screen is a grid of U+10EEEE cells whose foreground colour names the image. A
   * frame is what a synchronized update leaves in those cells. Implies `composes`.
   */
  readonly placeholders?: boolean;
  /**
   * Ways besides inline data in which the terminal takes images: it answers OK to graphics queries that use shared
   * memory (t=s) or a file (t=t). It reads neither, so give it `hangsAfterFirstImage` too.
   */
  readonly media?: readonly ('shm' | 'file')[];
  /**
   * Once the first image arrives the terminal stops: it takes and answers no more graphics commands, so no frame is
   * acknowledged and no shared memory object or file is read or removed.
   */
  readonly hangsAfterFirstImage?: boolean;
  /** False: the terminal answers no colour query (OSC 10, 11 and 4), as some terminals do. */
  readonly answersColours?: boolean;
  /**
   * Milliseconds the terminal waits between the first byte of each reply (ESC) and the rest, as a slow link can cut
   * a reply between two reads. Replies keep their order.
   */
  readonly pauseInReplies?: number;
  /** Called with each whole frame as it is drawn, so a test can see every one, not just the latest. */
  readonly onFrame?: (frame: Frame) => void;
}

export class Terminal {
  private setup: TerminalSetup;
  private readonly connection: Connection;
  private pending = '';
  private image: Image | undefined;
  private latest: Image | undefined;
  private drawn = 0;
  private titled: string | undefined;
  private text = '';
  // Only a terminal that composes keeps these.
  private readonly images = new Map<string, Image>();
  private readonly placements = new Map<string, Placement>();
  private screen: readonly Placement[] | undefined;
  private cursor = { row: 0, col: 0 };
  private synchronized = false;
  private changed = false;
  private unnamed = 0;
  // Only a terminal that shows placeholders keeps these.
  private readonly virtual = new Map<string, { cols: number; rows: number }>();
  private readonly cells = new CellGrid();
  private utf8 = Buffer.alloc(0);
  private shown: Frame | undefined;
  private hung = false;
  private replies: Promise<void> = Promise.resolve();

  constructor(connection: Connection) {
    this.connection = connection;
    this.setup = connection.setup;
  }

  /** The size in cells and pixels, as pixel reads it from the stream variables. */
  get size(): string {
    const { cols, rows } = this.setup;
    return `${cols}x${rows},${cols * CELL.width}x${rows * CELL.height}`;
  }

  /** Sends a key as this terminal's keyboard protocol encodes it: 'q', 'ctrl+o', 'alt+left', 'ctrl+[', 'enter'. */
  press(key: string): void {
    this.connection.send(this.setup.keyboard === 'kitty' ? kittyKey(key) : legacyKey(key));
  }

  /** Sends each character as a key press. */
  type(text: string): void {
    for (const character of text) this.press(character);
  }

  /** Resizes the terminal and reports it in band, as a terminal does once the app asked for that. */
  resize(cols: number, rows: number): void {
    this.setup = { ...this.setup, cols, rows };
    this.connection.resize?.(cols, rows);
    this.connection.send(`\x1b[48;${rows};${cols};${rows * CELL.height};${cols * CELL.width}t`);
  }

  /** Sends a signal to the program in the terminal, as a shell's kill would. */
  signal(name: NodeJS.Signals): void {
    if (!this.connection.signal) throw new Error('this terminal runs no process of the test\'s own');
    this.connection.signal(name);
  }

  /** The last whole frame pixel drew, decoded; undefined before the first. */
  frame(): Frame | undefined {
    if (this.connection.placeholders) return this.shown;
    if (this.connection.composes) return this.screen && composite(this.screen);
    const image = this.latest;
    if (!image) return undefined;
    return frameOf(image.width, image.height, decode(image));
  }

  /**
   * What the placeholder cells of `grid` show of the images this terminal holds, on a screen of the grid's size: each
   * cell shows its part of its image fitted into the virtual placement's cells, as Kitty does. Undefined when no cell
   * shows an image. Takes cells from elsewhere too, such as `tmux capture-pane -e`.
   */
  fromCells(grid: CellGrid): Frame | undefined {
    const placed = grid.placeholders();
    const width = grid.cols * CELL.width;
    const height = grid.rows * CELL.height;
    const screen = Buffer.alloc(width * height * 4);
    let shown = 0;
    for (const cell of placed) {
      const image = this.images.get(String(cell.image));
      const area = this.virtual.get(String(cell.image));
      if (!image || !area || cell.x >= grid.cols || cell.y >= grid.rows) continue;
      const pixels = decode(image);
      const areaWidth = area.cols * CELL.width;
      const areaHeight = area.rows * CELL.height;
      const scale = Math.min(areaWidth / image.width, areaHeight / image.height);
      const left = (areaWidth - image.width * scale) / 2;
      const top = (areaHeight - image.height * scale) / 2;
      for (let dy = 0; dy < CELL.height; dy++) {
        for (let dx = 0; dx < CELL.width; dx++) {
          const sx = Math.floor((cell.col * CELL.width + dx - left) / scale);
          const sy = Math.floor((cell.row * CELL.height + dy - top) / scale);
          if (sx < 0 || sy < 0 || sx >= image.width || sy >= image.height) continue;
          const from = (sy * image.width + sx) * 4;
          pixels.copy(screen, ((cell.y * CELL.height + dy) * width + cell.x * CELL.width + dx) * 4, from, from + 4);
        }
      }
      shown += 1;
    }
    return shown === 0 ? undefined : frameOf(width, height, screen);
  }

  /** How many whole frames pixel drew. */
  get frames(): number {
    return this.drawn;
  }

  /** The window title the app set last (OSC 2). */
  title(): string | undefined {
    return this.titled;
  }

  /** Everything the app wrote except image data. */
  output(): string {
    return this.text;
  }

  /** The app's exit code once it exited, else undefined. */
  exitCode(): number | undefined {
    return this.connection.exitCode();
  }

  /** Bytes from the app. */
  receive(chunk: Buffer): void {
    this.pending += chunk.toString('latin1');
    let at = 0;
    for (;;) {
      const start = this.pending.indexOf('\x1b', at);
      if (start === -1) {
        this.print(this.pending.slice(at));
        this.pending = '';
        return;
      }
      this.print(this.pending.slice(at, start));
      const end = sequenceEnd(this.pending, start);
      if (end === -1) {
        this.pending = this.pending.slice(start);
        return;
      }
      this.handle(this.pending.slice(start, end));
      at = end;
    }
  }

  // Text between escape sequences; a terminal that shows placeholders puts it in its cells.
  private print(latin1: string): void {
    if (latin1 === '') return;
    this.text += latin1;
    if (!this.connection.placeholders) return;
    // UTF-8 may be cut between chunks: keep an incomplete character for the next one.
    const bytes = Buffer.concat([this.utf8, Buffer.from(latin1, 'latin1')]);
    let end = bytes.length;
    for (let back = 1; back <= Math.min(3, bytes.length); back++) {
      const byte = bytes[bytes.length - back] ?? 0;
      if ((byte & 0xc0) === 0x80) continue;
      const need = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : byte >= 0xc0 ? 2 : 1;
      if (need > back) end = bytes.length - back;
      break;
    }
    this.utf8 = bytes.subarray(end);
    if (this.cells.write(bytes.subarray(0, end).toString('utf8'))) this.touch();
  }

  private handle(sequence: string): void {
    const kind = sequence[1];
    if (kind === 'P' && this.connection.placeholders && sequence.startsWith('\x1bPtmux;')) {
      // tmux passes the inside through with each doubled ESC made single again.
      const inside = sequence.slice('\x1bPtmux;'.length, -2).replaceAll('\x1b\x1b', '\x1b');
      for (let at = inside.indexOf('\x1b'); at !== -1; ) {
        const end = sequenceEnd(inside, at);
        if (end === -1) break;
        this.handle(inside.slice(at, end));
        at = inside.indexOf('\x1b', end);
      }
      return;
    }
    if (kind === '_') return this.graphics(sequence.slice(2, -2));
    this.text += sequence;
    if (kind === ']') return this.osc(sequence.slice(2).replace(/(\x07|\x1b\\)$/, ''));
    if (kind === '[') return this.csi(sequence.slice(2));
  }

  // An answer to a query of the app's.
  private reply(bytes: string): void {
    const pause = this.connection.pauseInReplies;
    if (!pause) return this.connection.send(bytes);
    this.replies = this.replies.then(async () => {
      this.connection.send(bytes.slice(0, 1));
      await new Promise((resolve) => setTimeout(resolve, pause));
      this.connection.send(bytes.slice(1));
    });
  }

  private osc(body: string): void {
    const colours = COLOURS[this.setup.background];
    if (body.startsWith('2;')) this.titled = body.slice(2);
    else if (this.connection.answersColours === false) return;
    else if (body === '10;?') this.reply(`\x1b]10;rgb:${colours.fg}\x1b\\`);
    else if (body === '11;?') this.reply(`\x1b]11;rgb:${colours.bg}\x1b\\`);
    else {
      const index = /^4;(\d+);\?$/.exec(body)?.[1];
      if (index !== undefined) this.reply(`\x1b]4;${index};rgb:${colours.palette[Number(index)] ?? colours.fg}\x1b\\`);
    }
  }

  private csi(body: string): void {
    const { cols, rows, keyboard } = this.setup;
    if (this.connection.placeholders && this.cells.csi(body)) return this.touch();
    if ((this.connection.composes || this.connection.placeholders) && this.screenCsi(body)) return;
    if (body === '?u') {
      if (keyboard === 'kitty') this.reply('\x1b[?0u');
    } else if (body === '16t') this.reply(`\x1b[6;${CELL.height};${CELL.width}t`);
    else if (body === '14t') this.reply(`\x1b[4;${rows * CELL.height};${cols * CELL.width}t`);
    else if (body === '18t') this.reply(`\x1b[8;${rows};${cols}t`);
    else if (body === '>0q' || body === '>q') this.reply('\x1bP>|fake-terminal 1.0\x1b\\');
    else if (body === 'c') this.reply('\x1b[?62;22c');
    else {
      const mode = /^\?(\d+)\$p$/.exec(body)?.[1];
      if (mode !== undefined) this.reply(`\x1b[?${mode};0$y`);
    }
  }

  // What a composing terminal does with the cursor, synchronized updates and status reports; true when handled.
  private screenCsi(body: string): boolean {
    const move = /^(\d*)(?:;(\d*))?[Hf]$/.exec(body);
    if (move && !this.connection.placeholders) {
      this.cursor = { row: Number(move[1] || 1) - 1, col: Number(move[2] || 1) - 1 };
    } else if (body === '?2026h') {
      this.synchronized = true;
    } else if (body === '?2026l') {
      this.synchronized = false;
      this.show();
    } else if (body === '5n') {
      this.reply('\x1b[0n');
    } else if (body === '6n') {
      this.reply(`\x1b[${this.cursor.row + 1};${this.cursor.col + 1}R`);
    } else if (body === '?996n') {
      this.reply(`\x1b[?997;${this.setup.background === 'light' ? 2 : 1}n`);
    } else return false;
    return true;
  }

  private graphics(body: string): void {
    if (!body.startsWith('G')) return;
    const separator = body.indexOf(';');
    const keys = new Map(
      (separator === -1 ? body.slice(1) : body.slice(1, separator)).split(',').map((pair) => {
        const [key = '', value = ''] = pair.split('=');
        return [key, value] as const;
      }),
    );
    const payload = separator === -1 ? '' : body.slice(separator + 1);
    const action = keys.get('a');
    if (this.hung) return;
    if (action === 'q') {
      // Images come inline, where the test can read them, unless the test asked for shared memory or files.
      const medium = keys.get('t') ?? 'd';
      const media = this.connection.media ?? [];
      const ok = medium === 'd' || (medium === 's' && media.includes('shm')) || (medium === 't' && media.includes('file'));
      this.reply(`\x1b_Gi=${keys.get('i') ?? '0'};${ok ? 'OK' : 'ENOTSUPPORTED:inline only'}\x1b\\`);
      return;
    }
    if (this.connection.hangsAfterFirstImage && (action === 'T' || action === 't')) {
      this.hung = true;
      return;
    }
    const composes = this.connection.composes || this.connection.placeholders;
    if (composes && action === 'p') return this.place(keys);
    if (composes && action === 'd') return this.erase(keys);
    if (action === 'T' || action === 't') {
      this.image = {
        width: Number(keys.get('s')),
        height: Number(keys.get('v')),
        compressed: keys.get('o') === 'z',
        payload: [],
        keys,
      };
    }
    if (!this.image || (action !== undefined && action !== 'T' && action !== 't')) return;
    this.image.payload.push(payload);
    if (keys.get('m') !== '1') {
      const image = this.image;
      this.image = undefined;
      if (composes) return this.store(image);
      this.latest = image;
      this.drawn += 1;
    }
  }

  // A whole image arrived. Sending an id again replaces the image and takes its placements with it.
  private store(image: Image): void {
    const id = image.keys.get('i') ?? `unnamed-${++this.unnamed}`;
    this.unplace((placed) => placed === id);
    this.virtual.delete(id);
    this.images.set(id, image);
    if (image.keys.get('a') === 'T') this.place(new Map([...image.keys, ['i', id]]));
    else this.touch();
  }

  // Puts an image at the cursor; the same image and placement id again moves that placement.
  private place(keys: ReadonlyMap<string, string>): void {
    const id = keys.get('i') ?? '';
    const image = this.images.get(id);
    if (!image) return;
    const number = (key: string) => Number(keys.get(key) ?? 0);
    if (keys.get('U') === '1') {
      // A virtual placement: shown only where placeholder cells name the image.
      this.virtual.set(id, { cols: number('c'), rows: number('r') });
      return this.touch();
    }
    const sourceX = number('x');
    const sourceY = number('y');
    this.placements.set(`${id}/${keys.get('p') ?? `unnamed-${++this.unnamed}`}`, {
      image,
      sourceX,
      sourceY,
      width: Math.min(number('w') || image.width, image.width - sourceX),
      height: Math.min(number('h') || image.height, image.height - sourceY),
      x: this.cursor.col * CELL.width + number('X'),
      y: this.cursor.row * CELL.height + number('Y'),
      z: number('z'),
    });
    this.touch();
  }

  // a=d: every placement (d=a or A, the default), or those of one image (d=i or I). Upper case also frees the data.
  private erase(keys: ReadonlyMap<string, string>): void {
    const what = keys.get('d') ?? 'a';
    const id = keys.get('i') ?? '';
    const placement = keys.get('p');
    if (what === 'a' || what === 'A') this.unplace(() => true);
    else if (what === 'i' || what === 'I') {
      this.unplace((image, p) => image === id && (placement === undefined || p === placement));
    } else return;
    if (what === 'A') this.images.clear();
    if (what === 'I') this.images.delete(id);
    if (what === 'i' || what === 'I') this.virtual.delete(id);
    this.touch();
  }

  private unplace(match: (image: string, placement: string) => boolean): void {
    for (const key of this.placements.keys()) {
      const [image = '', placement = ''] = key.split('/');
      if (match(image, placement)) this.placements.delete(key);
    }
  }

  private touch(): void {
    this.changed = true;
    if (!this.synchronized) this.show();
  }

  // What is on the screen now becomes the latest frame. An emptied screen, as on exit or between the deletes and
  // uploads of a resize, is no frame.
  private show(): void {
    if (!this.changed) return;
    this.changed = false;
    if (this.connection.placeholders) {
      this.cells.cols = this.setup.cols;
      this.cells.rows = this.setup.rows;
      const frame = this.fromCells(this.cells);
      if (!frame) return;
      this.shown = frame;
      this.drawn += 1;
      this.connection.onFrame?.(frame);
      return;
    }
    if (this.placements.size === 0) return;
    this.screen = [...this.placements.values()];
    this.drawn += 1;
    if (this.connection.onFrame) this.connection.onFrame(composite(this.screen));
  }
}

/** U+10EEEE, the placeholder character, and the diacritics that number rows and columns, in order. */
const PLACEHOLDER = 0x10eeee;
// prettier-ignore
const DIACRITICS = [
  0x0305, 0x030d, 0x030e, 0x0310, 0x0312, 0x033d, 0x033e, 0x033f, 0x0346, 0x034a, 0x034b, 0x034c, 0x0350, 0x0351,
  0x0352, 0x0357, 0x035b, 0x0363, 0x0364, 0x0365, 0x0366, 0x0367, 0x0368, 0x0369, 0x036a, 0x036b, 0x036c, 0x036d,
  0x036e, 0x036f, 0x0483, 0x0484, 0x0485, 0x0486, 0x0487, 0x0592, 0x0593, 0x0594, 0x0595, 0x0597, 0x0598, 0x0599,
  0x059c, 0x059d, 0x059e, 0x059f, 0x05a0, 0x05a1, 0x05a8, 0x05a9, 0x05ab, 0x05ac, 0x05af, 0x05c4, 0x0610, 0x0611,
  0x0612, 0x0613, 0x0614, 0x0615, 0x0616, 0x0617, 0x0657, 0x0658, 0x0659, 0x065a, 0x065b, 0x065d, 0x065e, 0x06d6,
  0x06d7, 0x06d8, 0x06d9, 0x06da, 0x06db, 0x06dc, 0x06df, 0x06e0, 0x06e1, 0x06e2, 0x06e4, 0x06e7, 0x06e8, 0x06eb,
  0x06ec, 0x0730, 0x0732, 0x0733, 0x0735, 0x0736, 0x073a, 0x073d, 0x073f, 0x0740, 0x0741, 0x0743, 0x0745, 0x0747,
  0x0749, 0x074a, 0x07eb, 0x07ec, 0x07ed, 0x07ee, 0x07ef, 0x07f0, 0x07f1, 0x07f3, 0x0816, 0x0817, 0x0818, 0x0819,
  0x081b, 0x081c, 0x081d, 0x081e, 0x081f, 0x0820, 0x0821, 0x0822, 0x0823, 0x0825, 0x0826, 0x0827, 0x0829, 0x082a,
  0x082b, 0x082c, 0x082d, 0x0951, 0x0953, 0x0954, 0x0f82, 0x0f83, 0x0f86, 0x0f87, 0x135d, 0x135e, 0x135f, 0x17dd,
  0x193a, 0x1a17, 0x1a75, 0x1a76, 0x1a77, 0x1a78, 0x1a79, 0x1a7a, 0x1a7b, 0x1a7c, 0x1b6b, 0x1b6d, 0x1b6e, 0x1b6f,
  0x1b70, 0x1b71, 0x1b72, 0x1b73, 0x1cd0, 0x1cd1, 0x1cd2, 0x1cda, 0x1cdb, 0x1ce0, 0x1dc0, 0x1dc1, 0x1dc3, 0x1dc4,
  0x1dc5, 0x1dc6, 0x1dc7, 0x1dc8, 0x1dc9, 0x1dcb, 0x1dcc, 0x1dd1, 0x1dd2, 0x1dd3, 0x1dd4, 0x1dd5, 0x1dd6, 0x1dd7,
  0x1dd8, 0x1dd9, 0x1dda, 0x1ddb, 0x1ddc, 0x1ddd, 0x1dde, 0x1ddf, 0x1de0, 0x1de1, 0x1de2, 0x1de3, 0x1de4, 0x1de5,
  0x1de6, 0x1dfe, 0x20d0, 0x20d1, 0x20d4, 0x20d5, 0x20d6, 0x20d7, 0x20db, 0x20dc, 0x20e1, 0x20e7, 0x20e9, 0x20f0,
  0x2cef, 0x2cf0, 0x2cf1, 0x2de0, 0x2de1, 0x2de2, 0x2de3, 0x2de4, 0x2de5, 0x2de6, 0x2de7, 0x2de8, 0x2de9, 0x2dea,
  0x2deb, 0x2dec, 0x2ded, 0x2dee, 0x2def, 0x2df0, 0x2df1, 0x2df2, 0x2df3, 0x2df4, 0x2df5, 0x2df6, 0x2df7, 0x2df8,
  0x2df9, 0x2dfa, 0x2dfb, 0x2dfc, 0x2dfd, 0x2dfe, 0x2dff, 0xa66f, 0xa67c, 0xa67d, 0xa6f0, 0xa6f1, 0xa8e0, 0xa8e1,
  0xa8e2, 0xa8e3, 0xa8e4, 0xa8e5, 0xa8e6, 0xa8e7, 0xa8e8, 0xa8e9, 0xa8ea, 0xa8eb, 0xa8ec, 0xa8ed, 0xa8ee, 0xa8ef,
  0xa8f0, 0xa8f1, 0xaab0, 0xaab2, 0xaab3, 0xaab7, 0xaab8, 0xaabe, 0xaabf, 0xaac1, 0xfe20, 0xfe21, 0xfe22, 0xfe23,
  0xfe24, 0xfe25, 0xfe26, 0x10a0f, 0x10a38, 0x1d185, 0x1d186, 0x1d187, 0x1d188, 0x1d189, 0x1d1aa, 0x1d1ab, 0x1d1ac,
  0x1d1ad, 0x1d242, 0x1d243, 0x1d244,
];
const NUMBER_OF = new Map(DIACRITICS.map((mark, n) => [mark, n]));

interface Cell {
  char: number;
  marks: number[];
  /** The foreground colour as a 256-colour index, or -1. */
  fg: number;
}

/** A screen of text cells: cursor moves, erasing, 256-colour foregrounds, and characters with their diacritics. */
export class CellGrid {
  cols = 0;
  rows = 0;
  private grid: (Cell | undefined)[][] = [];
  private row = 0;
  private col = 0;
  private fg = -1;

  /** Cells as `tmux capture-pane -p -e` prints them: one line of text and colours a row. */
  static fromLines(text: string, cols: number, rows: number): CellGrid {
    const grid = new CellGrid();
    grid.cols = cols;
    grid.rows = rows;
    text.split('\n').forEach((line, row) => {
      grid.row = row;
      grid.col = 0;
      for (let at = 0; at < line.length; ) {
        const esc = line.indexOf('\x1b[', at);
        const end = esc === -1 ? line.length : esc;
        grid.write(line.slice(at, end));
        if (esc === -1) break;
        let stop = esc + 2;
        while (stop < line.length && !/[@-~]/.test(line[stop] ?? '')) stop++;
        grid.csi(line.slice(esc + 2, stop + 1));
        at = stop + 1;
      }
    });
    return grid;
  }

  /** Writes text at the cursor; true when a cell changed. */
  write(text: string): boolean {
    let changed = false;
    for (const character of text) {
      const code = character.codePointAt(0) ?? 0;
      if (code === 0x0d) this.col = 0;
      else if (code === 0x0a) this.row += 1;
      else if (code < 0x20) continue;
      else if (NUMBER_OF.has(code) && this.col > 0) {
        this.grid[this.row]?.[this.col - 1]?.marks.push(code);
        changed = true;
      } else {
        (this.grid[this.row] ??= [])[this.col] = { char: code, marks: [], fg: this.fg };
        this.col += 1;
        changed = true;
      }
    }
    return changed;
  }

  /** The CSI sequences a placeholder grid uses; true when handled. */
  csi(body: string): boolean {
    const move = /^(\d*)(?:;(\d*))?[Hf]$/.exec(body);
    if (move) {
      this.row = Number(move[1] || 1) - 1;
      this.col = Number(move[2] || 1) - 1;
      return true;
    }
    if (body === '2J') {
      this.grid = [];
      return true;
    }
    const sgr = /^([\d;:]*)m$/.exec(body);
    if (!sgr) return false;
    const params = (sgr[1] || '0').split(';').map(Number);
    for (let i = 0; i < params.length; i++) {
      const p = params[i];
      if (p === 0 || p === 39) this.fg = -1;
      else if (p === 38 && params[i + 1] === 5) {
        this.fg = params[i + 2] ?? -1;
        i += 2;
      } else if (p === 38 && params[i + 1] === 2) i += 4;
    }
    return true;
  }

  /** Every placeholder cell with the image it names and the row and column of that image it shows. */
  placeholders(): { x: number; y: number; image: number; row: number; col: number }[] {
    const found: { x: number; y: number; image: number; row: number; col: number }[] = [];
    this.grid.forEach((line, y) => {
      let left: { image: number; row: number; col: number } | undefined;
      line.forEach((cell, x) => {
        if (!cell || cell.char !== PLACEHOLDER || cell.fg < 0) {
          left = undefined;
          return;
        }
        // The rules of the protocol: a missing diacritic carries on from the placeholder to the left.
        const [rowMark, colMark] = cell.marks.map((mark) => NUMBER_OF.get(mark) ?? 0);
        const same = left !== undefined && left.image === cell.fg;
        const row = rowMark ?? (same ? left!.row : 0);
        const col = colMark ?? (same && left!.row === row ? left!.col + 1 : 0);
        left = { image: cell.fg, row, col };
        found.push({ x, y, image: cell.fg, row, col });
      });
    });
    return found;
  }
}

function decode(image: Image): Buffer {
  if (image.decoded) return image.decoded;
  const raw = Buffer.from(image.payload.join(''), 'base64');
  image.decoded = image.compressed ? zlib.inflateSync(raw) : raw;
  return image.decoded;
}

function frameOf(width: number, height: number, rgba: Buffer): Frame {
  return {
    width,
    height,
    rgba,
    pixel(x, y) {
      const at = (y * width + x) * 4;
      return [rgba[at] ?? 0, rgba[at + 1] ?? 0, rgba[at + 2] ?? 0, rgba[at + 3] ?? 0];
    },
  };
}

// The placements drawn on a screen as large as they reach, so its size is what the app covered. Uncovered pixels are
// transparent black. An image above others lets them show through its clear pixels; no image here has half clear ones.
function composite(placements: readonly Placement[]): Frame {
  const width = Math.max(...placements.map((p) => p.x + p.width));
  const height = Math.max(...placements.map((p) => p.y + p.height));
  const screen = Buffer.alloc(width * height * 4);
  for (const { image, sourceX, sourceY, x, y, z, ...size } of [...placements].sort((a, b) => a.z - b.z)) {
    const pixels = decode(image);
    if (pixels.length !== image.width * image.height * 4) {
      throw new Error(`an image is not ${image.width}x${image.height} RGBA sent inline: it has ${pixels.length} bytes`);
    }
    for (let row = 0; row < size.height; row++) {
      const from = ((sourceY + row) * image.width + sourceX) * 4;
      const to = ((y + row) * width + x) * 4;
      if (z === 0) pixels.copy(screen, to, from, from + size.width * 4);
      else for (let at = 0; at < size.width * 4; at += 4) if (pixels[from + at + 3] !== 0) pixels.copy(screen, to + at, from + at, from + at + 4);
    }
  }
  return frameOf(width, height, screen);
}

// Where the escape sequence that starts at `start` ends, or -1 when it has not all arrived.
function sequenceEnd(text: string, start: number): number {
  const kind = text[start + 1];
  if (kind === undefined) return -1;
  if (kind === '_') {
    const end = text.indexOf('\x1b\\', start + 2);
    return end === -1 ? -1 : end + 2;
  }
  if (kind === 'P') {
    // tmux's passthrough doubles every ESC inside: only an ESC that is not doubled ends the string.
    for (let i = start + 2; i < text.length - 1; i++) {
      if (text[i] !== '\x1b') continue;
      if (text[i + 1] === '\x1b') i++;
      else if (text[i + 1] === '\\') return i + 2;
    }
    return -1;
  }
  if (kind === ']') {
    for (let i = start + 2; i < text.length; i++) {
      if (text[i] === '\x07') return i + 1;
      if (text[i] === '\x1b' && text[i + 1] === '\\') return i + 2;
    }
    return -1;
  }
  if (kind === '[') {
    for (let i = start + 2; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code >= 0x40 && code <= 0x7e) return i + 1;
    }
    return -1;
  }
  return start + 2;
}

interface Chord {
  readonly key: string;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
}

function chord(name: string): Chord {
  const parts = name.length === 1 ? [name] : name.split('+');
  const key = parts.pop() ?? '';
  return { key: key === '' ? '+' : key, ctrl: parts.includes('ctrl'), alt: parts.includes('alt'), shift: parts.includes('shift') };
}

// The Kitty keyboard protocol with the flags pixel pushes: every key as CSI u, with release events and the text it types.
function kittyKey(name: string): string {
  const { key, ctrl, alt, shift } = chord(name);
  const mods = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
  const arrow = ARROWS[key];
  if (arrow) return `\x1b[1;${mods}${arrow}\x1b[1;${mods}:3${arrow}`;
  const code = NAMED[key] ?? key.toLowerCase().codePointAt(0) ?? 0;
  const text = !ctrl && !alt && key.length === 1 ? `;${key.codePointAt(0)}` : '';
  return `\x1b[${code};${mods}${text}u\x1b[${code};${mods}:3u`;
}

// What a terminal without the Kitty protocol sends: control characters, ESC for alt, xterm's cursor keys.
function legacyKey(name: string): string {
  const { key, ctrl, alt, shift } = chord(name);
  const arrow = ARROWS[key];
  if (arrow) {
    const mods = 1 + (shift ? 1 : 0) + (alt ? 2 : 0) + (ctrl ? 4 : 0);
    return mods === 1 ? `\x1b[${arrow}` : `\x1b[1;${mods}${arrow}`;
  }
  const named = NAMED[key];
  let bytes = named === 13 ? '\r' : named !== undefined ? String.fromCharCode(named) : key;
  if (ctrl) bytes = String.fromCharCode((bytes.toUpperCase().codePointAt(0) ?? 0) & 0x1f);
  return alt ? `\x1b${bytes}` : bytes;
}
