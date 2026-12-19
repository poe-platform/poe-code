import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// A 16 x 12, 24-bit RGB Sun raster with black pixels and no colormap.
const bytes = new Uint8Array(32 + 16 * 12 * 3);
const view = new DataView(bytes.buffer);
[0x59a66a95, 16, 12, 24, 16 * 12 * 3, 3, 0, 0].forEach((value, index) => view.setUint32(index * 4, value));

test("file recognizes extensionless Sun raster content without guessing its MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", bytes);
  await writeFuseFile(fs, "/sample.sun", Buffer.from("ordinary text\n"));
  for (const [path, flags, expected] of [
    ["/sample", [], "Sun raster image data"],
    ["/sample", ["--mime-type"], "application/octet-stream"],
    ["/sample", ["-i"], "application/octet-stream; charset=binary"],
    ["/sample.sun", [], "ASCII text"],
    ["/sample.sun", ["--mime-type"], "text/plain"],
  ] as const) {
    const result = await run(["-b", ...flags, path], {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected + "\n");
  }
});

test("file closes split Sun raster stdin at the sniff cap or conclusive prefix", async () => {
  for (const maximum of [3, 4, 33, 65536]) {
    let closed = false;
    const stdin = (async function* () {
      try {
        for (const byte of bytes.subarray(0, Math.min(maximum, 33))) yield Uint8Array.of(byte);
        assert.fail("read beyond the sniff cap or conclusive header");
      } finally { closed = true; }
    })();
    const result = await run(["-b", "-"], { limits: { maxSniffBytes: maximum } }, { stdin });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, maximum < 4 ? "ISO-8859 text, with no line terminators\n" : "Sun raster image data\n");
    assert.equal(closed, true);
  }
});

test("file preserves the filesystem read cap for Sun raster content", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", bytes);
  for (const maximum of [3, 4]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const chunk = await memory.read(...args);
      readBytes += chunk.length;
      return chunk;
    } });
    const result = await run(["-b", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, maximum < 4 ? "ISO-8859 text, with no line terminators\n" : "Sun raster image data\n");
    assert.equal(readBytes, maximum);
  }
});
