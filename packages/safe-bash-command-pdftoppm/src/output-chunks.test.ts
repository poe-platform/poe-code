import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createPdftoppmCommand } from "./index.js";

const encoder = vi.hoisted(() => ({ chunks: undefined as (() => AsyncGenerator<Uint8Array>) | undefined }));
vi.mock("@poe-code/pdf-ast", async importOriginal => {
  const ast = await importOriginal<typeof import("@poe-code/pdf-ast")>();
  return { ...ast, encodeRetainedPng: (...args: Parameters<typeof ast.encodeRetainedPng>) => encoder.chunks ? encoder.chunks() : ast.encodeRetainedPng(...args) };
});
afterEach(() => { encoder.chunks = undefined; });

async function fixture() {
  const fs = createMemoryFuseFileSystem(), doc = PdfDocument.create();
  doc.addPage([2, 2]); await writeFuseFile(fs, "/in.pdf", doc.save());
  await writeFuseFile(fs, "/out.png", Uint8Array.of(42));
  const controller = new AbortController();
  const argumentValues = createCommandArguments(["-png", "-singlefile", "in.pdf", "out"]);
  const context = { fs, command: "pdftoppm", args: argumentValues.args, argumentValues, cwd: "/", env: {}, signal: controller.signal,
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} } };
  return { fs, controller, context };
}

test("single-file publication coalesces borrowed encoder chunks into bounded writes with backpressure", async () => {
  const f = await fixture(), publish = f.fs.publish!.bind(f.fs), sizes: number[] = [];
  let advanced = 0, closed = false;
  const expected: Uint8Array[] = [];
  encoder.chunks = async function* () {
    const scratch = new Uint8Array(90000);
    try {
      for (const length of [33, 21, 8, 16384, 90000, 90000, 443, 16]) {
        scratch.fill(++advanced); const bytes = scratch.subarray(0, length);
        expected.push(bytes.slice()); yield bytes;
      }
    } finally { closed = true; }
  };
  f.fs.publish = async (parent, name, source, options) => {
    async function* slowSink() {
      for await (const bytes of source) {
        sizes.push(bytes.length);
        const before = bytes.slice(), position = advanced;
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(advanced, position, "producer must wait for consumer");
        assert.deepEqual(bytes, before, "yielded bytes must remain stable until consumed");
        yield bytes;
      }
      assert.equal(closed, true, "encoder must close before publication");
    }
    return publish(parent, name, slowSink(), options);
  };
  try {
    assert.equal((await createPdftoppmCommand().execute(f.context)).exitCode, 0);
    assert.deepEqual(sizes, [65536, 65536, 65536, 297]);
    assert.deepEqual(await readFuseFile(f.fs, "/out.png"), new Uint8Array(Buffer.concat(expected)));
  } finally { await f.fs.destroy(); }
});

test.each(["cancel", "producer", "sink"])("coalesced output closes producer and preserves destination on %s failure", async mode => {
  const f = await fixture(), reason = new Error(mode), publish = f.fs.publish!.bind(f.fs);
  let closed = false, advanced = 0;
  encoder.chunks = async function* () {
    try {
      yield new Uint8Array(mode === "sink" ? 90000 : 1);
      advanced++;
      if (mode === "cancel") f.controller.abort(reason);
      else if (mode === "producer") throw reason;
      yield Uint8Array.of(2);
    } finally { closed = true; }
  };
  if (mode === "sink") f.fs.publish = async (parent, name, source, options) => publish(parent, name, (async function* () {
    for await (const bytes of source) { yield bytes; throw reason; }
  })(), options);
  try {
    await assert.rejects(async () => await createPdftoppmCommand().execute(f.context), error => error === reason);
    assert.equal(closed, true);
    assert.equal(advanced, mode === "sink" ? 0 : 1);
    assert.deepEqual(await readFuseFile(f.fs, "/out.png"), Uint8Array.of(42));
  } finally { await f.fs.destroy(); }
});
