import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { evalSyncFile } from "./index.js";
import { proxyFs, run } from "./helpers.js";

// FFmpeg 7.0.2 BMP; exact output recorded with file/libmagic 5.45.
const sample = Buffer.from("424db6010000000000003600000028000000100000000800000001001800000000008001000000000000000000000000000000000000" + "208040".repeat(128), "hex");
const description = "PC bitmap, Windows 3.x format, 16 x 8 x 24, image size 384, cbSize 438, bits offset 54\n";

test("file reports recorded BMP descriptions and MIME in sync and async paths", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.bin", sample);
    for (const [options, expected] of [
      [[], description], [["--mime-type"], "image/bmp\n"],
      [["--mime"], "image/bmp; charset=binary\n"], [["--mime-encoding"], "binary\n"],
    ] as const) {
      for (const brief of [false, true]) {
        const args = [...(brief ? ["-b"] : []), ...options, "/input.bin"];
        const result = await run(args, {}, { fs });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, (brief ? "" : "/input.bin: ") + expected);
        assert.equal(evalSyncFile(undefined, args, () => sample, () => "file"), result.stdout);
      }
    }
  } finally { await fs.destroy(); }
});

test("BMP metadata finishes within 49 bytes while MIME still finishes at 33", async () => {
  for (const [options, expected, cutoff] of [
    [[], description, 49], [["--mime-type"], "image/bmp\n", 33],
    [["--mime"], "image/bmp; charset=binary\n", 33], [["--mime-encoding"], "binary\n", 33],
  ] as const) {
    for (const chunkSize of [1, 17, 64]) {
      let consumed = 0, closed = false;
      const stdin = (async function* () {
        try {
          for (let offset = 0; offset < sample.length; offset += chunkSize) {
            const chunk = sample.subarray(offset, offset + chunkSize);
            consumed += chunk.length;
            yield chunk;
          }
          assert.fail("read the entire BMP stream");
        } finally { closed = true; }
      })();
      const result = await run(["-b", ...options, "-"], {}, { stdin });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
      assert.equal(consumed, Math.ceil(cutoff / chunkSize) * chunkSize);
      assert.equal(closed, true);
    }
  }
});

test("BMP regular-file inspection stops and releases its handle before raster reads", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/input.bin", sample);
    let consumed = 0, released = false;
    let signal: AbortSignal | undefined;
    const fs = proxyFs(memory, {
      async read(...args: Parameters<typeof memory.read>) {
        const bytes = await memory.read(...args);
        consumed += bytes.length;
        signal = args[4]?.signal;
        return bytes;
      },
      async release(...args: Parameters<typeof memory.release>) {
        released = true;
        assert.equal(signal?.aborted, true);
        return memory.release(...args);
      },
    });
    const result = await run(["-b", "/input.bin"], { limits: { maxChunkBytes: 1 } }, { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, description);
    assert.equal(consumed, 49);
    assert.equal(released, true);
  } finally { await memory.destroy(); }
});

test("BMP optional metadata respects short input, sniff caps and resource budgets", async () => {
  for (const length of [18, 33, 37, 38, 49]) {
    const expected = length < 38 ? "PC bitmap image data\n" : description;
    const short = await run(["-b", "-"], {}, { stdin: toByteSource(sample.subarray(0, length)) });
    assert.equal(short.exitCode, 0);
    assert.equal(short.stdout, expected);
    for (const [args, maximum] of [[[], length], [["-P", `bytes=${length}`], 4096]] as const) {
      const result = await run(["-b", ...args, "-"], { limits: { maxSniffBytes: maximum } }, { stdin: toByteSource(sample) });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
  }
  for (const limits of [{ maxInputBytes: 32 }, { maxSteps: 40 }]) {
    const result = await run(["-b", "-"], { limits }, { stdin: toByteSource(sample) });
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes("limit"));
  }
});
