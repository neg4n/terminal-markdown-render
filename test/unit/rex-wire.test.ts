import * as fc from "fast-check";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, test } from "vitest";

import { chooseRevision, encode, frameReader, handshake, parse } from "../../src/rex/wire";
import type { Frame, ToRex } from "../../src/rex/wire";

// Lines that Rex 1.1.0-preview.2 and preview.4 sent, with the paths and ids replaced.
const BLOCK = "block:00000000-0000-7000-8000-000000000001";
const recorded = {
  hello:
    '{"type":"hello","api_revision":69,"rex_version":"1.1.0-preview.4","name":"tmdr","state_dir":"/state/plugins/state/tmdr","scratch_dir":"/state/plugins/run/1/scratch/tmdr","host_id":"00000000-0000-4000-8000-000000000000","sessions_saved":true,"data_endpoint":"/config/plugins/0a1b2c3d/1/0.sock"}',
  ping: '{"type":"ping","id":7,"timeout_ms":10000}',
  create: `{"type":"block.create","id":1,"timeout_ms":30000,"session_id":"session:1","block_id":"${BLOCK}","creator":"com.neg4n.tmdr","flavor":"preview","options":{"path":"/docs/README.md"}}`,
  restore: `{"type":"block.restore","id":2,"timeout_ms":30000,"session_id":"session:1","block_id":"${BLOCK}","creator":"com.neg4n.tmdr","flavor":"preview","dir":"/scratch/restore-1"}`,
  snapshot: `{"type":"block.snapshot","id":3,"timeout_ms":1999,"block_id":"${BLOCK}","dir":"/scratch/snapshot-1"}`,
  close: `{"type":"block.close","id":4,"timeout_ms":3000,"block_id":"${BLOCK}"}`,
  terminal: `{"type":"terminal.open","id":5,"timeout_ms":5000,"block_id":"${BLOCK}","stream_id":4,"token":"ddMB0ZgQPH6OSY7_tm5_4w","size":{"columns":80,"rows":24,"cell_width":8,"cell_height":16},"env":["TERM=xterm-256color","COLORTERM=truecolor"]}`,
  cancel: `{"type":"data.cancel","block_id":"${BLOCK}","stream_id":4,"cause":"other"}`,
  event: `{"type":"block.event","block_id":"${BLOCK}","seq":3,"event":{"type":"session_attached","payload":{"session_id":"session:1","block_id":"${BLOCK}"}}}`,
  shutdown: '{"type":"shutdown","grace_ms":5000}',
};

const request = (line: string): unknown => {
  const message = parse(line);
  return message.kind === "request" ? message.body : message;
};
const call = (method: string, args: unknown): unknown =>
  request(JSON.stringify({ type: "block.call", id: 9, block_id: BLOCK, method, args }));

describe("messages from Rex", () => {
  it("reads the recorded ones", () => {
    expect(parse(recorded.hello)).toEqual({ kind: "hello", revision: 69, endpoint: "/config/plugins/0a1b2c3d/1/0.sock" });
    expect(parse(recorded.ping)).toEqual({ kind: "request", id: 7, body: { kind: "ping" } });
    expect(request(recorded.create)).toEqual({ kind: "create", block: BLOCK, file: "/docs/README.md" });
    expect(request(recorded.restore)).toEqual({ kind: "restore", block: BLOCK, file: null, dir: "/scratch/restore-1" });
    expect(request(recorded.snapshot)).toEqual({ kind: "snapshot", block: BLOCK, dir: "/scratch/snapshot-1" });
    expect(request(recorded.close)).toEqual({ kind: "close", block: BLOCK });
    expect(parse(recorded.cancel)).toEqual({ kind: "cancel", block: BLOCK, stream: 4 });
    expect(parse(recorded.event)).toEqual({ kind: "event", block: BLOCK, seq: 3 });
    expect(parse(recorded.shutdown)).toEqual({ kind: "shutdown", graceMs: 5000 });
    expect(parse('{"type":"shutdown"}')).toEqual({ kind: "shutdown", graceMs: 0 });
    expect(request(recorded.terminal)).toMatchObject({
      kind: "terminal",
      terminal: {
        block: BLOCK,
        stream: 4,
        size: { columns: 80, rows: 24, cellWidth: 8, cellHeight: 16 },
        env: { TERM: "xterm-256color", COLORTERM: "truecolor" },
      },
    });
  });

  it("reads the calls", () => {
    const file = { kind: "file", name: "a.md", path: "/docs/a.md", mime: "text/markdown", size: 3 };
    const other = { kind: "file", name: "b.md", path: "/docs/b.md" };
    const directory = { kind: "directory", name: "docs", path: "/docs" };
    expect(call("open", { items: [file, other], index: 1 })).toMatchObject({ call: { method: "open", file: "/docs/b.md" } });
    expect(call("open", { items: [file] })).toMatchObject({ call: { method: "open", file: "/docs/a.md" } });
    expect(call("open", { items: [directory], index: 0 })).toMatchObject({ call: { method: "open", file: null } });
    expect(call("scroll_to_line", { line: 120 })).toMatchObject({ call: { method: "scroll_to_line", line: 120 } });
    expect(call("where", undefined)).toMatchObject({ call: { method: "where" } });
  });

  it("refuses a request it cannot use, and says which kind of mistake it is", () => {
    const bad = (code: string): unknown => expect.objectContaining({ kind: "unusable", code });
    expect(call("scroll_to_line", { line: 0 })).toEqual(bad("invalid_input"));
    expect(call("scroll_to_line", { line: 1.5 })).toEqual(bad("invalid_input"));
    expect(call("scroll_to_line", {})).toEqual(bad("invalid_input"));
    expect(call("open", {})).toEqual(bad("invalid_input"));
    expect(call("open", { items: [], index: 0 })).toEqual(bad("invalid_input"));
    expect(call("dance", {})).toEqual(bad("not_found"));
    expect(request('{"type":"data.open","id":3}')).toEqual(bad("not_found"));
    expect(request(recorded.create.replace("/docs/", "docs/"))).toEqual(bad("invalid_input"));
    expect(request(recorded.terminal.replace('"columns":80', '"columns":0'))).toEqual(bad("invalid_input"));
    expect(request(recorded.close.replace(BLOCK, ""))).toEqual(bad("invalid_input"));
  });

  it("passes over what it does not know, and never throws", () => {
    for (const line of ['{"type":"stopping"}', '{"type":"ack","block_id":"b","seq":1}', "[]", "null", "{}"]) {
      expect(parse(line)).toEqual({ kind: "ignored" });
    }
    expect(parse("not json")).toMatchObject({ kind: "unreadable" });
    expect(parse('{"type":"cancel","id":18,"cause":"abandoned"}')).toEqual({ kind: "ignored" });
    expect(parse('{"type":"shutdown","grace_ms":"soon"}')).toMatchObject({ kind: "unreadable" });
    fc.assert(fc.property(fc.json(), (line) => void parse(line)));
  });
});

test("it speaks revision 69 to Rex, and nothing to an older one", () => {
  expect([60, 68, 69, 80].map(chooseRevision)).toEqual([null, null, 69, 69]);
});

describe("messages to Rex", () => {
  const sent = (message: ToRex): unknown => JSON.parse(encode(message));
  const asked = parse(recorded.close);
  if (asked.kind !== "request" || asked.body.kind !== "close") throw new Error("the recorded close did not parse");
  const { block } = asked.body;
  const created = request(recorded.create) as { file: never };
  const place = { file: created.file, line: 12 };

  it("answers in the reply Rex takes", () => {
    const answer = (what: Extract<ToRex, { kind: "answer" }>["answer"]) => sent({ kind: "answer", id: 5, answer: what });
    expect(answer({ kind: "done" })).toEqual({ type: "reply", id: 5, result: {} });
    expect(answer({ kind: "declined" })).toEqual({ type: "reply", id: 5, result: { declined: true } });
    expect(answer({ kind: "where", place })).toEqual({ type: "reply", id: 5, result: { file: "/docs/README.md", line: 12 } });
    expect(answer({ kind: "where", place: null })).toEqual({ type: "reply", id: 5, result: { file: null } });
    expect(answer({ kind: "refused", code: "conflict", message: "no" })).toEqual({
      type: "reply",
      id: 5,
      error: { code: "conflict", message: "no" },
    });
  });

  it("offers a block that opens Markdown and needs no path", () => {
    const welcome: any = sent({ kind: "welcome", revision: 69, version: "1.2.3" });
    expect(welcome).toMatchObject({
      type: "welcome",
      api_revision: 69,
      version: "1.2.3",
      creators: [{ name: "com.neg4n.tmdr", flavors: [{ name: "preview", ui: ["terminal"], open: [{ types: ["text/markdown"] }] }] }],
    });
    expect(JSON.stringify(welcome)).not.toContain('"required":["path"]');
    const [{ description, api, flavors }] = welcome.creators;
    expect(Object.keys(api.methods)).toEqual(["open", "scroll_to_line", "where"]);
    expect(Object.keys(api.events)).toEqual(["scrolled"]);
    // The file browser leaves out index for a single file.
    expect(api.methods.open.input_schema.required).toEqual(["items"]);
    // Rex drops a creator without a description.
    for (const text of [description, flavors[0].description, flavors[0].title]) expect(text).not.toBe("");
  });

  it("numbers what a block does, and says how a terminal ended", () => {
    expect(sent({ kind: "ack", block, seq: 3 })).toEqual({ type: "ack", block_id: BLOCK, seq: 3 });
    expect(sent({ kind: "scrolled", block, seq: 1, place })).toEqual({
      type: "block.action",
      block_id: BLOCK,
      seq: 1,
      action: { type: "event", payload: { name: "scrolled", payload: { file: "/docs/README.md", line: 12 } } },
    });
    expect(sent({ kind: "checkpoint", block, seq: 2 })).toMatchObject({ seq: 2, action: { type: "checkpoint" } });
    expect(sent({ kind: "bye", reason: "shutdown" })).toEqual({ type: "bye", reason: "shutdown" });
    const closed = (ending: Extract<ToRex, { kind: "terminal-closed" }>["ending"]) =>
      sent({ kind: "terminal-closed", block, stream: 4, delivered: 250, ending });
    expect(closed({ kind: "failed", message: "boom" })).toEqual({
      type: "data.closed",
      block_id: BLOCK,
      stream_id: 4,
      code: 0,
      count: 250,
      message: "boom",
      terminal_result: "failed",
    });
    expect(closed({ kind: "done" })).toMatchObject({ terminal_result: "done" });
    expect(closed({ kind: "stopped" })).toMatchObject({ terminal_result: "stopped" });
    expect(closed({ kind: "canceled" })).toMatchObject({ terminal_result: "failed" });
    expect(closed({ kind: "lost" })).toMatchObject({ terminal_result: "failed", message: "EOF" });
  });
});

describe("a terminal connection", () => {
  it("starts with 0x01 and the token's 16 bytes", () => {
    const opened = parse(recorded.terminal);
    if (opened.kind !== "request" || opened.body.kind !== "terminal") throw new Error("the recorded line did not parse");
    expect(Buffer.from(handshake(opened.body.terminal.token)).toString("hex")).toBe("0175d301d198103c7e8e498effb66e7fe3");
  });

  const RECORDED_RESIZE = "0200000010" + "00000064" + "0000001e" + "00000008" + "00000010";
  const RECORDED_INPUT = "01000000016a";

  function read(chunks: Uint8Array[]): { typed: string; sizes: unknown[] } {
    const frames: Frame[] = [];
    const reader = frameReader((frame) => {
      // The bytes are only lent, so they are read here.
      frames.push(frame.kind === "input" ? { kind: "input", bytes: Uint8Array.from(frame.bytes) } : frame);
    });
    for (const chunk of chunks) reader(chunk);
    return {
      typed: Buffer.concat(frames.flatMap((frame) => (frame.kind === "input" ? [frame.bytes] : []))).toString(),
      sizes: frames.flatMap((frame) => (frame.kind === "resize" ? [frame.size] : [])),
    };
  }

  it("reads the same frames however the bytes are cut, and skips unknown kinds and odd resizes", () => {
    const bytes = Buffer.from(
      [
        RECORDED_INPUT,
        "030000000100", // watched
        RECORDED_RESIZE,
        "04000000027b7d", // the kind that carries JSON
        "020000000f" + "01".repeat(15), // a resize one byte short
        "0300000000", // no payload
        "0100000003" + Buffer.from("abc").toString("hex"),
      ].join(""),
      "hex",
    );
    const expected = { typed: "jabc", sizes: [{ columns: 100, rows: 30, cellWidth: 8, cellHeight: 16 }] };
    for (let cut = 0; cut <= bytes.length; cut++) {
      expect(read([bytes.subarray(0, cut), bytes.subarray(cut)])).toEqual(expected);
    }
    expect(read([...bytes].map((byte) => Uint8Array.of(byte)))).toEqual(expected);
  });

  it("passes input on before its frame is complete", () => {
    expect(read([Buffer.from("01ffffffff" + Buffer.from("early").toString("hex"), "hex")]).typed).toBe("early");
  });
});

test("only wire.ts holds Rex's member names", () => {
  const directory = path.join(__dirname, "..", "..", "src", "rex");
  const names = /block_id|stream_id|session_id|api_revision|data_endpoint|grace_ms|terminal_result|cell_width|cell_height|options_schema|input_schema/;
  const holders = fs.readdirSync(directory).filter((file) => names.test(fs.readFileSync(path.join(directory, file), "utf8")));
  expect(holders).toEqual(["wire.ts"]);
});
