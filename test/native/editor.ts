import fs from 'node:fs';
import net from 'node:net';

import { expect, onTestFinished } from 'vitest';

// The editor's side of scroll sync, as lua/terminal-markdown-render/init.lua speaks it: JSON lines over the preview's
// socket. {"file"} says which file the preview shows, {"file", "line"} which source line is at the top of a view.

export interface Message {
  readonly file: string;
  readonly line?: number;
}

export async function connect(socket: string): Promise<{ received: Message[]; send(message: Message): void }> {
  await expect.poll(() => fs.existsSync(socket), { timeout: 5000, message: `a socket at ${socket}` }).toBe(true);
  const client = net.createConnection(socket);
  onTestFinished(() => {
    client.destroy();
  });
  const received: Message[] = [];
  let pending = '';
  client.setEncoding('utf8');
  client.on('data', (chunk: string) => {
    const lines = (pending + chunk).split('\n');
    pending = lines.pop() ?? '';
    for (const line of lines) received.push(JSON.parse(line) as Message);
  });
  await new Promise<void>((resolve, reject) => {
    client.once('connect', resolve);
    client.once('error', reject);
  });
  return { received, send: (message) => client.write(`${JSON.stringify(message)}\n`) };
}
