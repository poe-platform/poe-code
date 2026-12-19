import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectPng, pngChunk } from "./png.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
function fixture(color: number, interlace: number, pixels = deflateSync(new Uint8Array(color === 3 ? 2 : 5))): Uint8Array {
  return new Uint8Array(Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", new Uint8Array([0, 0, 0, 1, 0, 0, 0, 1, 8, color, 0, 0, interlace])),
    ...(color === 3 ? [pngChunk("PLTE", new Uint8Array(3))] : []),
    pngChunk("IDAT", pixels), pngChunk("IEND", new Uint8Array()),
  ]));
}

// ExifTool 13.59 PNG.pm IHDR PrintConv values (offsets 10, 11 and 12).
for (const [color, interlace, label] of [[3, 0, "Noninterlaced"], [6, 1, "Adam7 Interlace"]] as const) {
  test(`PNG methods: color ${color}, interlace ${interlace}, selected JSON values`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = fixture(color, interlace);
    try {
      await writeFuseFile(fs, "/a.png", input);
      for (const numeric of [false, true]) {
        for (const [tag, expected] of Object.entries({
          Compression: numeric ? 0 : "Deflate/Inflate",
          Filter: numeric ? 0 : "Adaptive",
          Interlace: numeric ? interlace : label,
        })) {
          let stdout = "", stderr = "";
          const cleanups: (() => void | Promise<void>)[] = [];
          try {
            const result = await createExiftoolCommand().execute({
              command: "exiftool", args: ["-j", ...(numeric ? ["-n"] : []), "-" + tag, "/a.png"],
              fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
              stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
              stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
              registerCleanup(cleanup) { cleanups.push(cleanup); },
            });
            assert.equal(result.exitCode, 0, stderr);
            assert.equal(stderr, "");
            assert.deepEqual(JSON.parse(stdout), [{ SourceFile: "/a.png", [tag]: expected }]);
          } finally { for (const cleanup of cleanups) await cleanup(); }
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/a.png"), input);
    } finally { await fs.destroy(); }
  });
}

test("PNG methods support SDK selection, numeric overrides and group names", () => {
  const { args } = createExiftoolArguments({ files: ["a.png"], format: "json", groupFamily: 1,
    tags: ["PNG:Compression", "PNG:Filter", "PNG:Interlace#"],
  }, { signal });
  assert.deepEqual(JSON.parse(evalSyncExiftool(undefined, args, () => fixture(6, 1))!), [{
    SourceFile: "a.png", "PNG:Compression": "Deflate/Inflate", "PNG:Filter": "Adaptive", "PNG:Interlace": 1,
  }]);
});

test("PNG methods retain only their field bytes, charge limits and do not decode IDAT", () => {
  // Deliberately invalid compressed pixels: metadata inspection must not inflate them.
  const input = fixture(6, 1, Buffer.from([255]));
  const resources = new Resources({ signal });
  const tags = inspectPng(input, resources).tags;
  for (const [name, position, value] of [["Compression", 10, 0], ["Filter", 11, 0], ["Interlace", 12, 1]] as const) {
    const tag = tags.find(tag => tag.name === name);
    assert.equal(tag?.value, String(value));
    assert.equal(tag.offset, 16 + position);
    assert.deepEqual(tag.raw, new Uint8Array([value]));
    assert.notEqual(tag.raw.buffer, input.buffer);
    assert.equal(tag.raw.buffer.byteLength, 1);
  }
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectPng(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
  assert.throws(() => inspectPng(input, { signal: AbortSignal.abort(new Error("cancel methods")) }), /cancel methods/);
});
