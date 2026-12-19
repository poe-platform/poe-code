import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// A 1x1, 24-bit X11 ZPixmap header with an empty window name.
const header = Buffer.alloc(101);
[101, 7, 2, 24, 1, 1, 0, 0, 32, 0, 32, 32, 4, 4,
  0xff0000, 0xff00, 0xff, 8, 256, 0, 1, 1, 0, 0, 0]
  .forEach((value, index) => header.writeUInt32BE(value, index * 4));

test("file recognizes extensionless XWD content through the public command", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sample", header);
    for (const [args, expected] of [
      [[], "X-Window screen dump image data, version X11"],
      [["--mime-type"], "image/x-xwindowdump"],
    ] as const) {
      const result = await run(["-b", ...args, "/sample"], {}, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
    }
    await writeFuseFile(fs, "/sample.xwd", Buffer.from("ordinary text\n"));
    assert.equal((await run(["-b", "--mime-type", "/sample.xwd"], {}, { fs })).stdout, "text/plain\n");
  } finally { await fs.destroy(); }
});

test("file retains XWD sniff limits at the border field boundary", async () => {
  const memory = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(memory, "/sample", header);
    for (const [maximum, expected] of [[99, "application/octet-stream"], [100, "image/x-xwindowdump"]] as const) {
      let readBytes = 0;
      const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
        const bytes = await memory.read(...args);
        readBytes += bytes.length;
        return bytes;
      } });
      const result = await run(["-b", "--mime-type", "-P", "bytes=1000", "/sample"],
        { limits: { maxSniffBytes: maximum } }, { fs });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + "\n");
      assert.equal(readBytes, maximum);
    }
  } finally { await memory.destroy(); }
});

test("file closes split XWD stdin at the caller sniff cap", async () => {
  let closed = false;
  const stdin = (async function* () {
    try {
      for (const byte of header.subarray(0, 100)) yield Uint8Array.of(byte);
      assert.fail("read beyond the XWD sniff cap");
    } finally { closed = true; }
  })();
  const result = await run(["-bi", "-"], { limits: { maxSniffBytes: 100 } }, { stdin });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "image/x-xwindowdump; charset=binary\n");
  assert.equal(closed, true);
});
