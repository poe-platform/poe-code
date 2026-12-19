import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

const sample = Buffer.from("664c6143000000220480048000000e00000e02b110f000000080348a9791dc41b89796ec3808b5b5262f8400002e0d0000004c61766635392e32372e3130300100000015000000656e636f6465723d4c61766635392e32372e313030fff86d08007f2b1174000000bfa7", "hex");
const description = "FLAC audio bitstream data, 16 bit, mono, 11.025 kHz, 128 samples\n";

test("file describes FLAC from virtual paths and fragmented stdin without consuming the whole stream", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/input", sample);
    for (const [args, expected] of [[[], description], [["--mime"], "audio/flac; charset=binary\n"]] as const) {
      let readBytes = 0;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const bytes = await memory.read(...args);
        readBytes += bytes.length;
        return bytes;
      } });
      const named = await run(["-b", ...args, "/input"], { limits: { maxSniffBytes: 42 } }, { fs });
      assert.equal(named.exitCode, 0);
      assert.equal(named.stderr, "");
      assert.equal(named.stdout, expected);
      assert.equal(readBytes, 42);
      for (const chunkSize of [1, 17, 64]) {
        let closed = false;
        let readBytes = 0;
        const stdin = (async function* () {
          try {
            for (let offset = 0; offset < sample.length; offset += chunkSize) {
              const chunk = sample.subarray(offset, offset + chunkSize);
              readBytes += chunk.length;
              yield chunk;
            }
            assert.fail("consumed the entire FLAC stream");
          } finally { closed = true; }
        })();
        const streamed = await run(["-b", ...args, "-"],
          { limits: { maxSniffBytes: 42, maxChunkBytes: 64, maxInputBytes: 128 } }, { stdin });
        assert.equal(streamed.exitCode, 0);
        assert.equal(streamed.stderr, "");
        assert.equal(streamed.stdout, expected);
        assert.equal(closed, true);
        assert.ok(readBytes <= 42 + chunkSize - 1);
      }
    }
    for (const [args, maximum, expected] of [
      [["-P", "bytes=1000"], 4, "FLAC audio bitstream data\n"],
      [["-P", "bytes=4"], 42, "FLAC audio bitstream data\n"],
      [["-P", "bytes=4", "--mime-type"], 42, "audio/flac\n"],
    ] as const) {
      const result = await run(["-b", ...args, "/input"], { limits: { maxSniffBytes: maximum } }, { fs: memory });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
  } finally { await memory.destroy(); }
});
