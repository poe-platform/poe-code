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

function png(color = 6, depth = 8, interlace = 0, bits?: readonly number[]): Uint8Array {
  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, 1);
  view.setUint32(4, 1);
  header.set([depth, color, 0, 0, interlace], 8);
  const channels = ({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as const)[color as 0 | 2 | 3 | 4 | 6];
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"), pngChunk("IHDR", header),
    ...(bits ? [pngChunk("sBIT", new Uint8Array(bits))] : []),
    ...(color === 3 ? [pngChunk("PLTE", new Uint8Array(3))] : []),
    pngChunk("IDAT", deflateSync(new Uint8Array(1 + Math.ceil(depth * channels / 8)))),
    pngChunk("IEND", new Uint8Array()),
  ]);
}

test("SignificantBits command reports channel depths for every PNG color type and bit depth", async () => {
  // ExifTool 13.59 PNG.pm: sBIT is an int8u sequence, with no print conversion.
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [color, channels, depths] of [
      [0, 1, [1, 2, 4, 8, 16]], [2, 3, [8, 16]], [3, 3, [1, 2, 4, 8]],
      [4, 2, [8, 16]], [6, 4, [8, 16]],
    ] as const) for (const depth of depths) for (const interlace of [0, 1]) {
      const bits = Array.from({ length: channels }, (_, index) => Math.max(1, (color === 3 ? 8 : depth) - index));
      await writeFuseFile(fs, "/image.png", png(color, depth, interlace, bits));
      for (const numeric of [false, true]) {
        let stdout = "", stderr = "";
        const cleanups: (() => void | Promise<void>)[] = [];
        try {
          const result = await createExiftoolCommand().execute({
            command: "exiftool", args: ["-s3", ...(numeric ? ["-n"] : []), "-SignificantBits", "/image.png"],
            fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
            registerCleanup(cleanup) { cleanups.push(cleanup); },
          });
          assert.equal(result.exitCode, 0, stderr);
          assert.equal(stdout, bits.join(" ") + "\n");
          assert.equal(stderr, "");
        } finally { for (const cleanup of cleanups) await cleanup(); }
      }
    }
  } finally { await fs.destroy(); }
});

test("SignificantBits supports SDK JSON selection and omits absent chunks", () => {
  for (const numeric of [false, true]) {
    const args = createExiftoolArguments({ files: ["image.png"], tags: ["SignificantBits"], format: "json", numeric }, { signal });
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args.args, () => png(6, 8, 0, [8, 7, 6, 5]))!), [
      { SourceFile: "image.png", SignificantBits: "8 7 6 5" },
    ]);
    assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args.args, () => png())!), [{ SourceFile: "image.png" }]);
  }
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-SignificantBits", "image.png"], () => png()), "");
});

test("PNG sBIT owns its bytes, stays read-only and survives unrelated metadata edits", () => {
  const input = png(6, 8, 0, [8, 7, 6, 5]);
  const original = new Uint8Array(input);
  const tag = inspectPng(input, { signal }).tags.find(tag => tag.name === "SignificantBits");
  assert.equal(tag?.value, "8 7 6 5");
  assert.equal(tag.group, "PNG");
  assert.equal(tag.rawName, "sBIT");
  assert.equal(tag.offset, 41);
  input.fill(0);
  assert.deepEqual(tag.raw, new Uint8Array([8, 7, 6, 5]));
  const edited = editPng(original, [{ name: "Title", operation: "set", value: "Changed" }], { signal });
  assert.deepEqual(edited.subarray(33, 49), original.subarray(33, 49));
  assert.deepEqual(editPng(edited, [{ name: "all", operation: "set", value: "" }], { signal }), original);
  assert.throws(() => editPng(original, [{ name: "SignificantBits", operation: "set", value: "8 8 8 8" }], { signal }), /Tag write not yet supported/);
});

test("PNG sBIT respects decoded, retained, work and input budgets and cancellation", () => {
  const input = png(6, 8, 0, [8, 7, 6, 5]);
  const resources = new Resources({ signal });
  inspectPng(input, resources);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectPng(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  assert.throws(() => inspectPng(input, { signal, maxInputBytes: input.length - 1 }), /budget exceeded/);
  const reason = new Error("cancel sBIT");
  assert.throws(() => inspectPng(input, { signal: AbortSignal.abort(reason) }), error => error === reason);
});
