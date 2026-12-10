import assert from "node:assert/strict";
import { Readable, Writable } from "node:stream";
import test from "node:test";
import { readFrames, writeFrame, MAX_FRAME_BYTES } from "../bridge/transport.mjs";

test("reads fragmented and adjacent frames without waiting for EOF", async () => {
  const bytes = [];
  const output = new Writable({ write(chunk, _encoding, done) { bytes.push(Buffer.from(chunk)); done(); } });
  await writeFrame(output, 1, 42, Buffer.from([0, 255, 17]));
  await writeFrame(output, 2, 9, Buffer.alloc(0));
  const data = Buffer.concat(bytes);
  const input = new Readable({ read() {} });
  const frames = readFrames(input);
  const first = frames.next();
  for (const byte of data.subarray(0, 12)) input.push(Buffer.from([byte]));
  assert.deepEqual((await first).value, { type: 1, id: 42, payload: Buffer.from([0, 255, 17]) });
  input.push(data.subarray(12));
  assert.deepEqual((await frames.next()).value, { type: 2, id: 9, payload: Buffer.alloc(0) });
  input.push(null);
  assert.equal((await frames.next()).done, true);
});

test("rejects oversized frames from the header before reading their payload", async () => {
  const header = Buffer.alloc(9);
  header.writeUInt32LE(MAX_FRAME_BYTES + 1);
  const input = new Readable({ read() {} });
  input.push(header);
  await assert.rejects(readFrames(input).next(), /frame.*limit/i);
  input.destroy();
});

test("rejects truncated headers and payloads", async () => {
  await assert.rejects(readFrames(Readable.from([Buffer.from([3, 0])])).next(), /truncated/i);
  const header = Buffer.alloc(9);
  header.writeUInt32LE(3);
  await assert.rejects(readFrames(Readable.from([header, Buffer.from([1])])).next(), /truncated/i);
});

test("waits for output consumption and preserves concurrent frame boundaries", async () => {
  const chunks = [];
  let release;
  const output = new Writable({ highWaterMark: 1, write(chunk, _encoding, done) {
    chunks.push(Buffer.from(chunk));
    release = done;
  } });
  let settled = false;
  const first = writeFrame(output, 1, 1, Buffer.from("one")).then(() => { settled = true; });
  const second = writeFrame(output, 1, 2, Buffer.from("two"));
  await Promise.resolve();
  assert.equal(settled, false);
  assert.equal(chunks.length, 1);
  release();
  await first;
  assert.equal(chunks.length, 2);
  release();
  await second;
  const frames = [];
  for await (const frame of readFrames(Readable.from(chunks))) frames.push([frame.id, frame.payload.toString()]);
  assert.deepEqual(frames, [[1, "one"], [2, "two"]]);
});

test("preserves output errors and refuses oversized writes", async () => {
  const reason = new Error("broken pipe");
  const output = new Writable({ write(_chunk, _encoding, done) { done(reason); } });
  output.on("error", () => {});
  await assert.rejects(writeFrame(output, 1, 1, Buffer.from("request")), error => error === reason);
  const target = new Writable({ write() { assert.fail("must reject before writing"); } });
  await assert.rejects(writeFrame(target, 1, 1, { byteLength: MAX_FRAME_BYTES + 1 }), /frame.*limit/i);
});
