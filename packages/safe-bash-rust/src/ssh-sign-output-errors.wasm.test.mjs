import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("native SSH signing reports signature output failures", async () => {
  const shell = new RustWasmBash({forceNative: true, files: {"/input": "signed data"}});
  try {
    const key = await shell.exec("ssh-keygen -t ed25519 -N '' -f /key");
    assert.equal(key.exitCode, 0, key.stderr);
    assert.equal((await shell.exec("mkdir /input.sig")).exitCode, 0);
    await writeFuseFile(shell.fs, "/input.sig/keep", new TextEncoder().encode("preserve"));
    const result = await shell.exec("ssh-keygen -Y sign -f /key -n file /input");
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /EISDIR|directory/);
    assert.equal(result.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(shell.fs, "/input.sig/keep")).toString(), "preserve");
  } finally { await shell.dispose(); }
});
