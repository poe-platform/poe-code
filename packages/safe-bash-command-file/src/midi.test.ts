import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// Recorded FILE5_45 magic/Magdir/audio expectation, independent of filename.
const midi = Buffer.from("4d546864000000060000000100604d54726b0000000400ff2f00", "hex");

for (const [args, expected] of [
  [[], "Standard MIDI data (format 0) using 1 track at 1/96"],
  [["--mime-type"], "audio/midi"],
] as const) {
  test(`file identifies MIDI ${args.length ? "MIME" : "description"} from named and fragmented input`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/sample", midi);
      const named = await run(["-b", ...args, "/sample"], {}, { fs });
      assert.equal(named.exitCode, 0);
      assert.equal(named.stderr, "");
      assert.equal(named.stdout, expected + "\n");
      let closed = false;
      let chunks = 0;
      const stdin = (async function* () {
        try {
          const bytes = Buffer.concat([midi, Buffer.alloc(44)]);
          for (let offset = 0; offset < bytes.length; offset += 7) {
            chunks++;
            yield bytes.subarray(offset, offset + 7);
          }
          assert.fail("read beyond the sniff cap");
        } finally { closed = true; }
      })();
      const streamed = await run(["-b", ...args, "-"],
        { limits: { maxSniffBytes: 64, maxChunkBytes: 7, maxInputBytes: 128 } }, { stdin });
      assert.equal(streamed.exitCode, 0);
      assert.equal(streamed.stderr, "");
      assert.equal(streamed.stdout, expected + "\n");
      assert.equal(closed, true);
      assert.ok(chunks <= 10);
    } finally { await fs.destroy(); }
  });
}

test("file preserves MIDI sniff limits and partial-field descriptions", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/sample", midi);
    for (const [maximum, expected] of [
      [4, "Standard MIDI data"], [9, "Standard MIDI data"],
      [10, "Standard MIDI data (format 0)"],
      [12, "Standard MIDI data (format 0) using 1 track"],
      [14, "Standard MIDI data (format 0) using 1 track at 1/96"],
    ] as const) {
      let readBytes = 0;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const bytes = await memory.read(...args);
        readBytes += bytes.length;
        return bytes;
      } });
      const result = await run(["-b", "-P", "bytes=1000", "/sample"],
        { limits: { maxSniffBytes: maximum } }, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
      assert.equal(readBytes, maximum);
    }
    await writeFuseFile(memory, "/sample.mid", Buffer.from("ordinary text\n"));
    assert.equal((await run(["-b", "--mime-type", "/sample.mid"], {}, { fs: memory })).stdout, "text/plain\n");
  } finally { await memory.destroy(); }
});
