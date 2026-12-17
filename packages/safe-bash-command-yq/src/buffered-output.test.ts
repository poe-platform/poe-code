import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, type ByteSource, type ByteSink } from "safe-bash-contracts";
import { createMikeYqCommand, type MikeYqOptions } from "./mike.js";
import { NativeWork } from "./native-work.js";

function run(input: string | ByteSource, options: MikeYqOptions = {}, args: string[] = [], stdout?: ByteSink, signal = new AbortController().signal) {
  const chunks: Uint8Array[] = [], events: string[] = [];
  const result = Promise.resolve(createMikeYqCommand(options).execute({
    command: "yq", ...createCommandArguments(["-p=json", "-r", ...args, ".[]", "-"]),
    cwd: "/", env: {}, fs: createMemoryFuseFileSystem(), signal,
    stdin: typeof input === "string" ? { async *[Symbol.asyncIterator]() { yield new TextEncoder().encode(input); } } : input,
    stdout: stdout ?? { async write(bytes) { chunks.push(bytes.slice()); events.push(new TextDecoder().decode(bytes)); } },
    stderr: { async write(bytes) { events.push(new TextDecoder().decode(bytes)); } },
  }));
  return { result, chunks, events };
}

test("coalesces small results into bounded writes and flushes each document", async () => {
  const { result, chunks } = run(JSON.stringify(Array(5000).fill("é😀")) + '\n["last","value"]');
  assert.equal((await result).exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), "é😀\n".repeat(5000) + "---\nlast\nvalue\n");
  assert.equal(chunks.length, 6);
  assert.ok(chunks.every(chunk => new TextDecoder().decode(chunk).length <= 4096));
  assert.equal(new TextDecoder().decode(chunks.at(-1)), "---\nlast\nvalue\n");
});

test("flushes before large results and preserves surrogate boundaries", async () => {
  const values = ["a", "b".repeat(4095) + "😀", "c", "d".repeat(4093) + "😀", "é"];
  const { result, chunks } = run(JSON.stringify(values));
  assert.equal((await result).exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString(), values.join("\n") + "\n");
  assert.equal(new TextDecoder().decode(chunks[0]), "a\n");
  assert.ok(chunks.every(chunk => new TextDecoder("utf-8", { fatal: true }).decode(chunk).length <= 4096));
});

for (const mode of ["limit", "encoding"] as const) test(`preserves accepted output before a late ${mode} failure`, async () => {
  const { result, events } = run('["a","b","\\u0000","c"]', mode === "limit" ? { limits: { maxOutputBytes: 4 } } : {}, mode === "encoding" ? ["-0"] : []);
  assert.equal((await result).exitCode, 1);
  assert.equal(events.slice(0, -1).join(""), mode === "limit" ? "a\nb\n" : "a\0b\0");
  assert.match(events.at(-1)!, mode === "limit" ? /maxOutputBytes/u : /contains NUL/u);
});

for (const mode of ["stall", "abort", "reject"] as const) test(`awaits ${mode} sinks without input read-ahead or retry`, async () => {
  let reads = 0, writes = 0, length = 0, release!: () => void, started!: () => void;
  const entered = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { release = resolve; });
  const controller = new AbortController(), failure = new Error(mode);
  const input = { async *[Symbol.asyncIterator]() {
    for (let i = 0; i < 2; i++) {
      assert.equal(length, i * 10000);
      reads++;
      yield new TextEncoder().encode(JSON.stringify(Array(5000).fill(1)) + "\n");
    }
  } };
  const { result } = run(input, {}, [], { async write(bytes) {
    writes++;
    if (writes === 1) { started(); await held; }
    if (mode === "reject") throw failure;
    length += bytes.length;
  } }, controller.signal);
  const checked = mode === "stall" ? result : assert.rejects(result, error => error === failure);
  await entered;
  assert.equal(reads, 1);
  assert.equal(writes, 1);
  assert.equal(length, 0);
  if (mode === "abort") controller.abort(failure);
  release();
  await checked;
  if (mode === "stall") {
    assert.equal(reads, 2);
    assert.equal(length, 20004);
    assert.equal(writes, 6);
  } else {
    assert.equal(reads, 1);
    assert.equal(writes, 1);
  }
});

test("discards buffered output when cancellation arrives between candidates", async t => {
  const controller = new AbortController(), failure = new Error("cancelled");
  const output = NativeWork.prototype.output;
  let charges = 0;
  t.mock.method(NativeWork.prototype, "output", function(this: NativeWork, bytes: number) {
    output.call(this, bytes);
    if (++charges === 2) controller.abort(failure);
  });
  const { result, chunks } = run('["a","b","c"]', {}, [], undefined, controller.signal);
  await assert.rejects(result, error => error === failure);
  assert.equal(chunks.length, 0);
});
