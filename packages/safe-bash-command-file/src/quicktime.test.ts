import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Recorded FILE5_45 magic/Magdir/animation expectation; signature-only fixture.
const bytes = new Uint8Array(323);
bytes.set(Buffer.from("0000001866747970717420200000000069736f6d6d703432", "hex"));

for (const input of ["/sample", "-"]) {
  test(`file recognizes QuickTime content through bounded reads from ${input}`, async t => {
    const memory = createMemoryFuseFileSystem();
    t.after(() => memory.destroy());
    await writeFuseFile(memory, "/sample", bytes);
    for (const [flags, expected] of [
      [[], "ISO Media, Apple QuickTime movie"],
      [["--mime-type"], "video/quicktime"],
      [["-i"], "video/quicktime; charset=binary"],
    ] as const) {
      let readBytes = 0, chunks = 0, releases = 0, closed = false;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const result = await memory.read(...args);
        readBytes += result.length;
        return result;
      }, async release(...args: Parameters<typeof memory.release>) {
        releases++;
        await memory.release(...args);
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
      } else {
        assert.ok(readBytes > 0 && readBytes <= 64);
        assert.equal(releases, 1);
      }
    }
    assert.deepEqual(await readFuseFile(memory, "/sample"), bytes);
  });
}

test("file never infers QuickTime content from a filename", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/sample.mov", Buffer.from("ordinary text\n"));
  const result = await run(["-b", "--mime-type", "/sample.mov"], {}, { fs });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "text/plain\n");
});
