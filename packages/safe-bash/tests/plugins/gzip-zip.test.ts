import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { gzipCommands } from "../../src/commands/gzip/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published gzip diagnoses additional ZIP entries through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(gzipCommands());
  t.after(() => shell.dispose());
  // Two deflated entries, a="first\n" and b="second\n"; GNU gzip 1.12 returns 2.
  await writeFuseFile(fs, "/archive.zip", Buffer.from(
    "UEsDBBQAAAAIAAAAIVAqs0rHCAAAAAYAAAABAAAAYUvLLCou4QIAUEsDBBQAAAAIAAAAIVB+wA8GCQAAAAcAAAABAAAAYitOTc7PS+ECAFBLAQIUAxQAAAAIAAAAIVAqs0rHCAAAAAYAAAABAAAAAAAAAAAAAACAAQAAAABhUEsBAhQDFAAAAAgAAAAhUH7ADwYJAAAABwAAAAEAAAAAAAAAAAAAAIABJwAAAGJQSwUGAAAAAAIAAgBeAAAATwAAAAAA", "base64"));
  const result = await shell.exec("gzip -dc /archive.zip");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "first\n");
  assert.equal(result.stderr, "gzip: /archive.zip has more than one entry--rest ignored\n");
});
