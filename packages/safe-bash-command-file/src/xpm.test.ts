import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { proxyFs, run } from "./helpers.js";

// 16 x 12 XPM fixture; expected output recorded with file 5.45.
const bytes = Buffer.from(`/* XPM */
static char *o42[] = {
/* columns rows colors chars-per-pixel */
"16 12 4 1 ",
"  c #D71E19",
". c #06DC2D",
"X c #F7DC19",
"o c #1E32BE",
/* pixels */
"        ........",
"        ........",
"        ........",
"        ........",
"        ........",
"        ........",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX",
"ooooooooXXXXXXXX"
};
`);

test("file identifies extensionless XPM content and ignores an unrelated xpm suffix", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/sample", bytes);
  await writeFuseFile(fs, "/sample.xpm", Buffer.from("ordinary text\n"));
  for (const [path, flags, expected] of [
    ["/sample", [], "X pixmap image text, 16 x 12 x 4, 1 chars/pixel"],
    ["/sample", ["--mime-type"], "image/x-xpixmap"],
    ["/sample", ["-i"], "image/x-xpixmap; charset=us-ascii"],
    ["/sample.xpm", [], "ASCII text"],
    ["/sample.xpm", ["--mime-type"], "text/plain"],
  ] as const) {
    const result = await run(["-b", ...flags, path], {}, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected + "\n");
  }
});

test("file recognizes split XPM headers and closes stdin at the sniff cap", async () => {
  let closed = false;
  const stdin = (async function* () {
    try {
      for (const byte of bytes.subarray(0, 28)) yield Uint8Array.of(byte);
      assert.fail("read beyond the sniff cap");
    } finally { closed = true; }
  })();
  const result = await run(["-b", "--mime-type", "-"], { limits: { maxSniffBytes: 28 } }, { stdin });
  assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
  assert.equal(result.stdout, "image/x-xpixmap\n");
  assert.equal(closed, true);
});

test("file bounds XPM filesystem reads even when the bytes parameter is larger", async () => {
  const memory = createMemoryFuseFileSystem();
  await writeFuseFile(memory, "/sample", bytes);
  for (const maximum of [27, 28]) {
    let readBytes = 0;
    const fs = proxyFs(memory, { async read(...args: Parameters<typeof memory.read>) {
      const chunk = await memory.read(...args);
      readBytes += chunk.length;
      return chunk;
    } });
    const result = await run(["-b", "--mime-type", "-P", "bytes=1000", "/sample"],
      { limits: { maxSniffBytes: maximum } }, { fs });
    assert.equal(result.exitCode, 0); assert.equal(result.stderr, "");
    assert.equal(result.stdout, maximum < 28 ? "text/plain\n" : "image/x-xpixmap\n");
    assert.equal(readBytes, maximum);
  }
});
