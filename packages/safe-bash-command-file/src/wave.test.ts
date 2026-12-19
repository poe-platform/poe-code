import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { proxyFs, run } from "./helpers.js";

const sample = Buffer.from("524946463400000057415645666d74201000000001000100401f0000401f000001000800646174611000000080808080808080808080808080808080", "hex");
const description = "RIFF (little-endian) data, WAVE audio, Microsoft PCM, 8 bit, mono 8000 Hz\n";

test("file describes WAVE from virtual paths and split stdin with bounded early termination", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/input", sample);
    for (const [args, expected, cutoff] of [
      [[], description, 49], [["--mime-type"], "audio/x-wav\n", 33],
      [["-i"], "audio/x-wav; charset=binary\n", 33], [["--mime-encoding"], "binary\n", 33],
    ] as const) {
      let readBytes = 0, released = false;
      let signal: AbortSignal | undefined;
      const fs = proxyFs(memory, {
        async read(...args: Parameters<typeof memory.read>) {
          const bytes = await memory.read(...args);
          readBytes += bytes.length;
          signal = args[4]?.signal;
          return bytes;
        },
        async release(...args: Parameters<typeof memory.release>) {
          released = true;
          assert.equal(signal?.aborted, true);
          return memory.release(...args);
        },
      });
      const named = await run(["-b", ...args, "/input"], { limits: { maxChunkBytes: 1 } }, { fs });
      assert.equal(named.exitCode, 0);
      assert.equal(named.stderr, "");
      assert.equal(named.stdout, expected);
      assert.equal(readBytes, cutoff);
      assert.equal(released, true);
      for (const size of [1, 17, 64]) {
        let closed = false, readBytes = 0;
        const stdin = (async function* () {
          try {
            for (let offset = 0; offset < sample.length; offset += size) {
              const chunk = sample.subarray(offset, offset + size);
              readBytes += chunk.length;
              yield chunk;
            }
            assert.fail("read beyond the conclusive WAVE prefix");
          } finally { closed = true; }
        })();
        const streamed = await run(["-b", ...args, "-"], {}, { stdin });
        assert.equal(streamed.exitCode, 0);
        assert.equal(streamed.stderr, "");
        assert.equal(streamed.stdout, expected);
        assert.equal(closed, true);
        assert.ok(readBytes <= cutoff + size - 1);
      }
    }
  } finally { await memory.destroy(); }
});

test("file retains WAVE short-prefix fallback, caps and input budgets", async () => {
  for (const args of [["-P", "bytes=12"], []]) {
    const result = await run(["-b", ...args, "-"], { limits: { maxSniffBytes: args.length ? 64 : 12 } }, { stdin: toByteSource(sample) });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "RIFF (little-endian) data, WAVE audio\n");
  }
  const short = await run(["-b", "-"], {}, { stdin: toByteSource(sample.subarray(0, 33)) });
  assert.equal(short.stdout, "RIFF (little-endian) data, WAVE audio, Microsoft PCM, mono 8000 Hz\n");
  const limited = await run(["-b", "-"], { limits: { maxInputBytes: 32 } }, { stdin: toByteSource(sample) });
  assert.notEqual(limited.exitCode, 0);
  assert.equal(limited.stdout, "");
});
