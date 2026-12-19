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
    const image = this.latest;
    if (!image) return undefined;
    const raw = Buffer.from(image.payload.join(''), 'base64');
    const rgba = image.compressed ? zlib.inflateSync(raw) : raw;
    return {
      width: image.width,
      height: image.height,
      pixel(x, y) {
        const at = (y * image.width + x) * 4;
        return [rgba[at] ?? 0, rgba[at + 1] ?? 0, rgba[at + 2] ?? 0, rgba[at + 3] ?? 0];
      },
    };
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
        this.text += this.pending.slice(at);
        this.pending = '';
        return;
      }
      this.text += this.pending.slice(at, start);
      const end = sequenceEnd(this.pending, start);
      if (end === -1) {
        this.pending = this.pending.slice(start);
        return;
      }
      this.handle(this.pending.slice(start, end));
      at = end;
    }
  }

  private handle(sequence: string): void {
    const kind = sequence[1];
    if (kind === '_') return this.graphics(sequence.slice(2, -2));
    this.text += sequence;
    if (kind === ']') return this.osc(sequence.slice(2).replace(/(\x07|\x1b\\)$/, ''));
    if (kind === '[') return this.csi(sequence.slice(2));
  }

  private osc(body: string): void {
    const colours = COLOURS[this.setup.background];
    if (body.startsWith('2;')) this.titled = body.slice(2);
    else if (body === '10;?') this.connection.send(`\x1b]10;rgb:${colours.fg}\x1b\\`);
    else if (body === '11;?') this.connection.send(`\x1b]11;rgb:${colours.bg}\x1b\\`);
    else {
      const index = /^4;(\d+);\?$/.exec(body)?.[1];
      if (index !== undefined) this.connection.send(`\x1b]4;${index};rgb:${colours.palette[Number(index)] ?? colours.fg}\x1b\\`);
    }
  }

  private csi(body: string): void {
    const { cols, rows, keyboard } = this.setup;
    if (body === '?u') {
      if (keyboard === 'kitty') this.connection.send('\x1b[?0u');
    } else if (body === '16t') this.connection.send(`\x1b[6;${CELL.height};${CELL.width}t`);
    else if (body === '14t') this.connection.send(`\x1b[4;${rows * CELL.height};${cols * CELL.width}t`);
    else if (body === '18t') this.connection.send(`\x1b[8;${rows};${cols}t`);
    else if (body === '>0q' || body === '>q') this.connection.send('\x1bP>|fake-terminal 1.0\x1b\\');
    else if (body === 'c') this.connection.send('\x1b[?62;22c');
    else {
      const mode = /^\?(\d+)\$p$/.exec(body)?.[1];
      if (mode !== undefined) this.connection.send(`\x1b[?${mode};0$y`);
    }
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
    if (action === 'q') {
      // Images come inline, where the test can read them: no shared memory and no files.
      const inline = keys.get('t') === undefined || keys.get('t') === 'd';
      this.connection.send(`\x1b_Gi=${keys.get('i') ?? '0'};${inline ? 'OK' : 'ENOTSUPPORTED:inline only'}\x1b\\`);
      return;
    }
    if (action === 'T' || action === 't') {
      this.image = {
        width: Number(keys.get('s')),
        height: Number(keys.get('v')),
        compressed: keys.get('o') === 'z',
        payload: [],
      };
    }
    if (!this.image || (action !== undefined && action !== 'T' && action !== 't')) return;
    this.image.payload.push(payload);
    if (keys.get('m') !== '1') {
      this.latest = this.image;
      this.image = undefined;
      this.drawn += 1;
    }
  }
}

// Where the escape sequence that starts at `start` ends, or -1 when it has not all arrived.
function sequenceEnd(text: string, start: number): number {
  const kind = text[start + 1];
  if (kind === undefined) return -1;
  if (kind === '_' || kind === 'P') {
    const end = text.indexOf('\x1b\\', start + 2);
    return end === -1 ? -1 : end + 2;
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
