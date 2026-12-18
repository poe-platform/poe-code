import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync } from "node:zlib";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool bounds PDF expansion even when the stream is not metadata", async t => {
  const input = Buffer.concat([
    Buffer.from("%PDF-1.7\n1 0 obj << /Filter /FlateDecode >> stream\n"),
    deflateSync(" ".repeat(4096)), Buffer.from("\nendstream\nendobj\n%%EOF"),
  ]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/fragment.pdf", input);
  for (const maxDecodedBytes of [Infinity, 2048]) {
    const shell = new Shell({ fs }).use(exiftoolCommands({ limits: { maxDecodedBytes } }));
    t.after(() => shell.dispose());
    const result = await shell.exec("exiftool -s3 -FileType /fragment.pdf");
    if (maxDecodedBytes === Infinity) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "PDF\n");
    } else {
      assert.notEqual(result.exitCode, 0);
      assert.equal(result.stdout, "");
    }
  }
});
