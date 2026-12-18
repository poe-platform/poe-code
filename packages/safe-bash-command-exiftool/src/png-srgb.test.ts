import assert from "node:assert/strict";
import { test } from "node:test";
import { fixture } from "../tests/fixtures.js";
import { editPng, inspectPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

const signal = new AbortController().signal;
const reported = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489000000017352474201d9c92c7f0000000b49444154789c6360000200000500017a5eab3f0000000049454e44ae426082", "hex"));

function withIntent(raw: Uint8Array): Uint8Array {
  const base = fixture();
  return new Uint8Array(Buffer.concat([base.subarray(0, 33), pngChunk("sRGB", raw), base.subarray(33)]));
}

test("PNG sRGB exposes all four rendering intents and numeric values", () => {
  // Recorded ExifTool 13.59 PNG.pm sRGB PrintConv table.
  for (const [value, label] of ["Perceptual", "Relative Colorimetric", "Saturation", "Absolute Colorimetric"].entries()) {
    const input = withIntent(new Uint8Array([value]));
    const tag = inspectPng(input, { signal }).tags.find(tag => tag.name === "SRGBRendering");
    assert.equal(tag?.value, String(value));
    assert.equal(tag.printValue, label);
    assert.equal(tag.group, "PNG");
    assert.equal(tag.chunkType, "sRGB");
    assert.equal(tag.offset, 41);
    input.fill(0);
    assert.deepEqual(tag.raw, new Uint8Array([value]));
    const read = () => withIntent(new Uint8Array([value]));
    assert.equal(evalSyncExiftool(undefined, ["-s3", "-SRGBRendering", "image.png"], read), label + "\n");
    assert.equal(evalSyncExiftool(undefined, ["-s3", "-n", "-SRGBRendering", "image.png"], read), value + "\n");
  }
  assert.equal(inspectPng(fixture(), { signal }).tags.some(tag => tag.name === "SRGBRendering"), false);
});

test("SRGBRendering is selectable through the typed SDK with numeric JSON output", () => {
  const args = createExiftoolArguments({ files: ["image.png"], tags: ["SRGBRendering"], format: "json", numeric: true }, { signal });
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args.args, () => reported)!), [{ SourceFile: "image.png", SRGBRendering: 1 }]);
});

test("PNG sRGB survives unrelated edits and metadata deletion byte for byte", () => {
  const edited = editPng(reported, [{ name: "Title", operation: "set", value: "Changed" }], { signal });
  assert.deepEqual(edited.subarray(33, 46), reported.subarray(33, 46));
  assert.equal(inspectPng(edited, { signal }).tags.find(tag => tag.name === "SRGBRendering")?.printValue, "Relative Colorimetric");
  assert.deepEqual(editPng(edited, [{ name: "all", operation: "set", value: "" }], { signal }), reported);
  assert.throws(() => editPng(reported, [{ name: "SRGBRendering", operation: "set", value: "0" }], { signal }), /Tag write not yet supported/);
});

test("PNG sRGB bounds malformed lengths, resource usage and cancellation", () => {
  for (const length of [0, 2]) assert.throws(() => inspectPng(withIntent(new Uint8Array(length)), { signal }), /sRGB length/);
  const resources = new Resources({ signal });
  inspectPng(reported, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectPng(reported, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  assert.throws(() => editPng(reported, [], { signal, maxOutputBytes: reported.length - 1 }), /output budget/);
  const reason = new Error("cancel sRGB");
  assert.throws(() => inspectPng(reported, { signal: AbortSignal.abort(reason) }), error => error === reason);
  assert.throws(() => editPng(reported, [], { signal: AbortSignal.abort(reason) }), error => error === reason);
});

test("SRGBRendering command admits escaped output before publishing bytes", async () => {
  const fs = createMemoryFuseFileSystem();
  const bytes = editPng(reported, [{ name: "Title", operation: "set", value: '<&"' }], { signal });
  await writeFuseFile(fs, "/image.png", bytes);
  let expectedBytes = 0;
  for (const bounded of [false, true]) {
    let stdout = "", stderr = "";
    const cleanups: (() => void | Promise<void>)[] = [];
    const pending = createExiftoolCommand({ limits: { maxOutputBytes: bounded ? expectedBytes - 1 : Infinity } }).execute({
      command: "exiftool", args: ["-j", "-SRGBRendering", "-Title", "image.png"], fs, cwd: "/", env: {}, signal,
      stdin: (async function* () {})(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); },
    });
    try {
      if (!bounded) {
        const result = await pending;
        assert.equal(result.exitCode, 0, stderr);
        assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "image.png", SRGBRendering: "Relative Colorimetric", Title: '<&"' }]);
        expectedBytes = new TextEncoder().encode(stdout).length;
      } else {
        await assert.rejects(async () => pending, /output.*exceeded/);
        assert.equal(stdout, "");
      }
    } finally { for (const cleanup of cleanups) await cleanup(); }
  }
});
