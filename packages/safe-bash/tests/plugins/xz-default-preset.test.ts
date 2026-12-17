import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, xzCommands } from "../../src/index.js";

test("published XZ plugin defaults to preset 6 and preserves explicit presets", async () => {
  const fs = createMemoryFuseFileSystem();
  const plain = "default compression preset\n".repeat(20);
  await writeFuseFile(fs, "/payload", new TextEncoder().encode(plain));
  const shell = new Shell({ fs }).use(xzCommands());
  try {
    const encoded = await shell.exec("xz -k /payload");
    assert.equal(encoded.exitCode, 0, encoded.stderr);
    assert.equal(encoded.stdout, "");
    assert.equal(encoded.stderr, "");
    assert.equal((await readFuseFile(fs, "/payload.xz"))[16], 22);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/payload")), plain);
    const decoded = await shell.exec("xz -dc /payload.xz");
    assert.equal(decoded.exitCode, 0, decoded.stderr);
    assert.equal(decoded.stdout, plain);
    const fast = await shell.exec("xz -1c /payload > /fast.xz");
    assert.equal(fast.exitCode, 0, fast.stderr);
    assert.equal((await readFuseFile(fs, "/fast.xz"))[16], 16);
  } finally {
    await shell.dispose();
  }
});
