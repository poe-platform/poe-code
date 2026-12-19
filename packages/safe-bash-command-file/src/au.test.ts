import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Recorded FILE5_45 magic/Magdir/audio expectation; no filename extension needed.
const sample = Buffer.from("2e736e6400000018000000100000000300001f400000000100000000000000000000000000000000", "hex");

for (const input of ["/sample", "-"]) {
  test(`file recognizes AU description and MIME from bounded ${input}`, async () => {
    const memory = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(memory, "/sample", sample);
      for (const [args, expected] of [
        [[], "Sun/NeXT audio data: 16-bit linear PCM, mono, 8000 Hz"],
        [["--mime-type"], "audio/basic"], [["-i"], "audio/basic; charset=binary"],
      ] as const) {
        let closed = false, chunks = 0, readBytes = 0;
        const stdin = (async function* () {
          try {
            for (let offset = 0; offset < 70; offset += 7) {
              chunks++;
              const chunk = new Uint8Array(7);
              chunk.set(sample.subarray(offset, offset + 7));
              yield chunk;
            }
            assert.fail("read beyond sniff cap");
          } finally { closed = true; }
        })();
        const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
          const chunk = await memory.read(...args);
          assert.ok(chunk.length <= 7);
          readBytes += chunk.length;
          return chunk;
        } });
        const result = await run(["-b", ...args, input], {
          limits: { maxSniffBytes: 64, maxChunkBytes: 7, maxInputBytes: 128 },
        }, { fs, stdin });
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
        assert.equal(result.stdout, expected + "\n");
        if (input === "-") { assert.equal(closed, true); assert.ok(chunks <= 10); }
        else assert.ok(readBytes <= 64);
      }
      await writeFuseFile(memory, "/text.au", Buffer.from("ordinary text\n"));
      assert.equal((await run(["-b", "--mime-type", "/text.au"], {}, { fs: memory })).stdout, "text/plain\n");
    } finally { await memory.destroy(); }
  });
}
