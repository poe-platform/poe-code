import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncFile } from "./index.js";
import { classify } from "./classify.js";
import { run } from "./helpers.js";

// FFmpeg 7.0.2 TIFF; exact description recorded with file/libmagic 5.45.
const sample = Buffer.from("49492a00b30100002f4080204080204080204080204080204080204080204080204080204080204080204080204080204080204080204080202f4080204080204080204080204080204080204080204080204080204080204080204080204080204080204080204080202f4080204080204080204080204080204080204080204080204080204080204080204080204080204080204080204080202f4080204080204080204080204080204080204080204080204080204080204080204080204080204080204080204080202f4080204080204080204080204080204080204080204080204080204080204080204080204080204080204080204080202f4080204080204080204080204080204080204080204080204080204080204080204080204080204080204080204080202f4080204080204080204080204080204080204080204080204080204080204080204080204080204080204080204080202f408020408020408020408020408020408020408020408020408020408020408020408020408020408020408020408020080008000800480000000100000048000000010000004c61766336312e332e313030000e00fe00040001000000000000000001040001000000100000000101040001000000080000000201030003000000900100000301030001000000058000000601030001000000020000001101040001000000080000001501030001000000030000001601040001000000a70000001701040001000000880100001a01050001000000960100001b010500010000009e010000280103000100000002000000310102000d000000a601000000000000", "hex");
const description = "TIFF image data, little-endian, direntries=14, height=8, bps=400, compression=PackBits (Macintosh RLE), PhotometricInterpretation=RGB, width=16";

test("TIFF metadata reaches brief and filename-prefixed sync and async output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.bin", sample);
  for (const [args, stdout] of [
    [["-b", "/input.bin"], `${description}\n`],
    [["/input.bin"], `/input.bin: ${description}\n`],
    [["--mime-type", "/input.bin"], "/input.bin: image/tiff\n"],
  ] as const) {
    const result = await run(args, {}, { fs });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
    assert.equal(evalSyncFile(undefined, args, () => sample), stdout);
  }
});

test("TIFF MIME output completes without requesting the metadata directory", async () => {
  for (const [option, stdout] of [
    ["--mime-type", "image/tiff\n"], ["--mime-encoding", "binary\n"], ["-i", "image/tiff; charset=binary\n"],
  ]) {
    let closed = false;
    const stdin = (async function* () {
      try {
        yield sample.subarray(0, 33);
        assert.fail("MIME output must not request the TIFF directory");
      } finally { closed = true; }
    })();
    const result = await run(["-b", option!, "-"], { limits: { maxSteps: 160 } }, { stdin });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(closed, true);
  }
});

test("TIFF descriptions read fragmented metadata within sniff and parameter caps", async () => {
  for (const maximum of [8, 33, 436, 449, sample.length]) {
    for (const parameter of [false, true]) {
      let reads = 0, closed = false;
      const stdin = (async function* () {
        try { for (const byte of sample) { reads++; yield Uint8Array.of(byte); } }
        finally { closed = true; }
      })();
      const result = await run(["-b", ...(parameter ? ["-P", `bytes=${maximum}`] : []), "-"],
        { limits: { maxSniffBytes: parameter ? 1000 : maximum } }, { stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, `${classify(sample.subarray(0, maximum), false).description}\n`);
      assert.equal(reads, maximum);
      assert.equal(closed, true);
    }
  }
});

test("TIFF metadata inspection retains input, chunk and work limits", async () => {
  for (const limit of ["input", "chunk", "step"] as const) {
    const result = await run(["-b", "-"], { limits: {
      maxInputBytes: limit === "input" ? 33 : 1000,
      maxChunkBytes: limit === "chunk" ? 33 : 1000,
      maxSteps: limit === "step" ? 160 : 10000,
    } }, { stdin: (async function* () { yield sample.subarray(0, 33); yield sample.subarray(33); })() });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, `file: ${limit} limit exceeded\n`);
  }
});
