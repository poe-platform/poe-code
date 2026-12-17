import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, xzCommands } from "../../src/index.js";

test("published XZ frontend honors shell environment, filename lists and information flags", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/payload", new TextEncoder().encode("hello\n"));
  await writeFuseFile(fs, "/names", new TextEncoder().encode("/payload.xz\n"));
  const shell = new Shell({ fs }).use(xzCommands());
  try {
    const info = await shell.exec("xz --robot --version");
    assert.equal(info.exitCode, 0, info.stderr);
    assert.equal(info.stdout, "XZ_VERSION=50080032\nLIBLZMA_VERSION=50080032\n");
    const encoded = await shell.exec("XZ_DEFAULTS=-0 XZ_OPT=--keep xz /payload");
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.equal((await readFuseFile(fs, "/payload.xz"))[16], 12);
    const listed = await shell.exec("xz -dv --files < /names");
    // Existing plaintext must be preserved unless force is explicitly selected.
    assert.equal(listed.exitCode, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/payload")), "hello\n");
    const decoded = await shell.exec("xz -dcv --files < /names");
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stdout, "hello\n");
    assert.equal(decoded.stderr, "/payload.xz: 64 B / 6 B > 9.999\n");
  } finally { await shell.dispose(); }
});
