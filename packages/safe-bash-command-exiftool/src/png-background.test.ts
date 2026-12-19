import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { editPng, inspectPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;

function backgroundPng(colorType: number, background?: readonly number[]): Uint8Array {
  const header = new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, colorType === 3 ? 8 : 16, colorType, 0, 0, 0]);
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colorType]!;
  return new Uint8Array(Buffer.concat([
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", header),
    ...(colorType === 3 ? [pngChunk("PLTE", new Uint8Array([255, 0, 0, 0, 255, 0]))] : []),
    ...(background ? [pngChunk("bKGD", new Uint8Array(background))] : []),
    pngChunk("IDAT", deflateSync(new Uint8Array(1 + channels * (colorType === 3 ? 1 : 2)))),
    pngChunk("IEND", new Uint8Array()),
  ]));
}

test("PNG BackgroundColor selects palette indices and unsigned big-endian samples", async () => {
  // ExifTool 13.59 PNG.pm: one byte is a palette index; otherwise unpack uint16 BE.
  for (const [colorType, bytes, expected] of [
    [3, [0], "0"], [3, [1], "1"],
    [0, [0, 0], "0"], [0, [255, 255], "65535"], [4, [128, 1], "32769"],
    [2, [0, 0, 1, 0, 255, 255], "0 256 65535"], [6, [0, 1, 0, 2, 0, 3], "1 2 3"],
  ] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/image.png", backgroundPng(colorType, bytes));
    for (const numeric of [false, true]) for (const json of [false, true]) {
      let stdout = "", stderr = "";
      const cleanups: (() => void | Promise<void>)[] = [];
      try {
        const result = await createExiftoolCommand().execute({
          command: "exiftool", args: [json ? "-j" : "-s3", ...(numeric ? ["-n"] : []), "-BackgroundColor", "image.png"],
          fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
          stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
          stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          registerCleanup(cleanup) { cleanups.push(cleanup); },
        });
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stderr, "");
        if (json) assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "image.png", BackgroundColor: expected.includes(" ") ? expected : Number(expected) }]);
        else assert.equal(stdout, expected + "\n");
      } finally { for (const cleanup of cleanups) await cleanup(); }
    }
  }
});

test("BackgroundColor is selectable through the SDK and absent chunks produce no value", () => {
  const args = createExiftoolArguments({ files: ["image.png"], tags: ["BackgroundColor"], format: "json", numeric: true }, { signal });
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args.args, () => backgroundPng(6, [0, 1, 0, 2, 0, 3]))!), [{ SourceFile: "image.png", BackgroundColor: "1 2 3" }]);
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args.args, () => backgroundPng(6))!), [{ SourceFile: "image.png" }]);
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-BackgroundColor", "image.png"], () => backgroundPng(6)), "");
});

test("PNG bKGD owns its bytes, remains read-only and survives metadata edits", () => {
  const input = backgroundPng(6, [0, 1, 0, 2, 0, 3]);
  const tag = inspectPng(input, { signal }).tags.find(tag => tag.name === "BackgroundColor");
  assert.equal(tag?.value, "1 2 3");
  assert.equal(tag.group, "PNG");
  assert.equal(tag.rawName, "bKGD");
  assert.equal(tag.chunkType, "bKGD");
  assert.equal(tag.offset, 41);
  const edited = editPng(input, [{ name: "Title", operation: "set", value: "Changed" }], { signal });
  assert.deepEqual(edited.subarray(33, 51), input.subarray(33, 51));
  assert.deepEqual(editPng(edited, [{ name: "all", operation: "set", value: "" }], { signal }), input);
  assert.throws(() => editPng(input, [{ name: "BackgroundColor", operation: "set", value: "4 5 6" }], { signal }), /Tag write not yet supported/);
  input.fill(0);
  assert.deepEqual(tag.raw, new Uint8Array([0, 1, 0, 2, 0, 3]));
});

test("PNG bKGD enforces chunk lengths, resource limits and cancellation", () => {
  for (const [colorType, lengths] of [[3, [0, 2]], [0, [1, 3]], [4, [0, 6]], [2, [2, 5, 7]], [6, [1, 4]]] as const) {
    for (const length of lengths) assert.throws(() => inspectPng(backgroundPng(colorType, Array<number>(length).fill(0)), { signal }), /bKGD length/);
  }
  const input = backgroundPng(6, [255, 255, 255, 255, 255, 255]);
  const resources = new Resources({ signal });
  inspectPng(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectPng(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  assert.throws(() => inspectPng(input, { signal, maxInputBytes: input.length - 1 }), /input budget exceeded/);
  const reason = new Error("cancel background");
  assert.throws(() => inspectPng(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
