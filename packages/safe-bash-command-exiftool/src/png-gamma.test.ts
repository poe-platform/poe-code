import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "../tests/fixtures.js";
import { editPng, inspectPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

const signal = new AbortController().signal;
const reported = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000467414d410000c3500099b5340000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));

function withGamma(raw: Uint8Array): Uint8Array {
  const base = fixture();
  return new Uint8Array(Buffer.concat([base.subarray(0, 33), pngChunk("gAMA", raw), base.subarray(33)]));
}

test("PNG gAMA reports the decoding gamma and owns its original bytes", () => {
  const input = reported.slice();
  const gamma = inspectPng(input, { signal }).tags.find(tag => tag.name === "Gamma");
  assert.equal(gamma?.value, "2");
  assert.equal(gamma.group, "PNG");
  assert.equal(gamma.chunkType, "gAMA");
  assert.equal(gamma.rawName, "gAMA");
  assert.equal(gamma.offset, 41);
  input.fill(0);
  assert.deepEqual(gamma.raw, new Uint8Array([0, 0, 195, 80]));
});

test("PNG gAMA matches ExifTool 13.59 PNG.pm ValueConv rounding and zero fallback", () => {
  // Recorded source rule: a ? int(1e9/a+0.5)/1e4 : original bytes.
  for (const [stored, expected] of [[45455, "2.2"], [30000, "3.3333"], [1, "100000"], [0xffffffff, "0"], [0, "\0\0\0\0"]] as const) {
    const raw = new Uint8Array(4);
    new DataView(raw.buffer).setUint32(0, stored);
    const gamma = inspectPng(withGamma(raw), { signal }).tags.find(tag => tag.name === "Gamma");
    assert.equal(gamma?.value, expected);
    assert.deepEqual(gamma.raw, raw);
  }
  assert.equal(inspectPng(fixture(), { signal }).tags.some(tag => tag.name === "Gamma"), false);
});

test("Gamma is selectable through CLI, synchronous execution and typed SDK", () => {
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-Gamma", "image.png"], () => reported), "2\n");
  const args = createExiftoolArguments({ files: ["image.png"], tags: ["Gamma"], format: "json", numeric: true }, { signal });
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args.args, () => reported)!), [{ SourceFile: "image.png", Gamma: 2 }]);
});

test("PNG gAMA survives unrelated text edits and metadata deletion byte for byte", () => {
  const edited = editPng(reported, [{ name: "Title", operation: "set", value: "Changed" }], { signal });
  assert.deepEqual(edited.subarray(33, 49), reported.subarray(33, 49));
  assert.equal(inspectPng(edited, { signal }).tags.find(tag => tag.name === "Gamma")?.value, "2");
  assert.deepEqual(editPng(edited, [{ name: "all", operation: "set", value: "" }], { signal }), reported);
  assert.throws(() => editPng(reported, [{ name: "Gamma", operation: "set", value: "1" }], { signal }), /Tag write not yet supported/);
});

test("PNG gAMA rejects invalid lengths and respects finite budgets and cancellation", () => {
  for (const length of [0, 3, 5]) assert.throws(() => inspectPng(withGamma(new Uint8Array(length)), { signal }), /gAMA length/);
  const resources = new Resources({ signal });
  inspectPng(reported, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectPng(reported, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  assert.throws(() => editPng(reported, [], { signal, maxOutputBytes: reported.length - 1 }), /output budget/);
  const reason = new Error("cancel gamma");
  assert.throws(() => inspectPng(reported, { signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.throws(() => editPng(reported, [], { signal: AbortSignal.abort(reason) }), error => error === reason);
});

test("Gamma command output admits escaped JSON and refuses bounded output before publication", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = editPng(reported, [{ name: "Title", operation: "set", value: '<&"' }], { signal });
  await writeFuseFile(fs, "/image.png", bytes);
  for (const maxOutputBytes of [Infinity, 20]) {
    let stdout = "", stderr = "";
    const cleanups: (() => void | Promise<void>)[] = [];
    const pending = createExiftoolCommand({ limits: { maxOutputBytes } }).execute({
      command: "exiftool", args: ["-j", "-Gamma", "-Title", "image.png"], fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    if (maxOutputBytes === Infinity) {
      const result = await pending;
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "image.png", Gamma: 2, Title: '<&"' }]);
    } else {
      await assert.rejects(async () => pending, /output.*exceeded/);
      assert.equal(stdout, "");
    }
    for (const cleanup of cleanups) await cleanup();
  }
  assert.deepEqual(await readFuseFile(fs, "/image.png"), bytes);
});
