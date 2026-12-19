import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Recorded FILE5_45 magic/Magdir/animation expectation; signature-only fixture.
const bytes = Buffer.alloc(323);
bytes.set(Buffer.from("00000018667479704d3441200000000069736f6d6d703432", "hex"));

for (const input of ["/sample", "-"]) {
  test(`file recognizes M4A content through bounded reads from ${input}`, async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/sample", bytes);
    for (const [flags, expected] of [
      [[], "ISO Media, Apple iTunes ALAC/AAC-LC (.M4A) Audio"],
      [["--mime-type"], "audio/x-m4a"],
      [["-i"], "audio/x-m4a; charset=binary"],
    ] as const) {
      let readBytes = 0, chunks = 0, closed = false;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const result = await memory.read(...args);
        readBytes += result.length;
        return result;
      } });
      const stdin = (async function* () {
        try {
          for (let offset = 0; offset < bytes.length; offset += 7) {
            chunks++;
            yield bytes.subarray(offset, offset + 7);
          }
        } finally { closed = true; }
      })();
      const result = await run(["-b", ...flags, input], {
        limits: { maxSniffBytes: 64, maxChunkBytes: 7, maxInputBytes: 128 },
      }, { fs, stdin });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected + "\n");
      if (input === "-") {
        assert.equal(closed, true);
        assert.ok(chunks > 0 && chunks <= 10);
      } else assert.ok(readBytes > 0 && readBytes <= 64);
    }
    assert.ok(bytes.equals(await readFuseFile(memory, "/sample")));
  });
}

test("file never infers M4A content from a filename", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample.m4a", Buffer.from("ordinary text\n"));
  const result = await run(["-b", "--mime-type", "/sample.m4a"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "text/plain\n");
});
