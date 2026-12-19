import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads compressed PNG metadata through shell execution", async () => {
  const base = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  const payload = Buffer.concat([Buffer.from("Title\0\0"), deflateSync("Compressed title")]);
  const chunk = Buffer.alloc(payload.length + 12);
  chunk.writeUInt32BE(payload.length);
  chunk.write("zTXt", 4);
  chunk.set(payload, 8);
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
  const bytes = Buffer.concat([base.subarray(0, 33), chunk, base.subarray(33)]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", bytes);
  const shell = new Shell({fs}).use(exiftoolCommands());
  try {
    const result = await shell.exec("exiftool -s3 -ImageWidth -Title /image.png");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "1\nCompressed title\n");
    assert.equal(result.stderr, "");
    const methods = await shell.exec("exiftool -j -Compression -Filter -Interlace# /image.png");
    assert.equal(methods.exitCode, 0, methods.stderr);
    assert.equal(methods.stderr, "");
    assert.deepEqual(JSON.parse(methods.stdout), [{ SourceFile: "/image.png",
      Compression: "Deflate/Inflate", Filter: "Adaptive", Interlace: 0 }]);
    assert.deepEqual(await readFuseFile(fs, "/image.png"), new Uint8Array(bytes));
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  } finally { await shell.dispose(); }
});

test("bundled exiftool XML preserves trailing spaces and escapes PNG metadata", async t => {
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAD3RFWHRUaXRsZQBBICY8PiInICCK+U9TAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -X -Title /image.png");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.ok(result.stdout.includes("<PNG:Title>A &amp;&lt;&gt;&quot;&apos;  </PNG:Title>"), result.stdout);
  assert.deepEqual(await readFuseFile(fs, "/image.png"), new Uint8Array(bytes));
});
