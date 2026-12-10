import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const operation of ["encrypt", "decrypt"]) test(`native GPG reports ${operation} output failures`, async () => {
  const shell = new RustWasmBash({forceNative: true, files: {"/input": "secret data"}});
  try {
    assert.equal((await shell.exec("mkdir /blocked")).exitCode, 0);
    await writeFuseFile(shell.fs, "/blocked/keep", new TextEncoder().encode("preserve"));
    const encrypted = await shell.exec("gpg --batch --passphrase secret -c -o /encrypted /input");
    assert.equal(encrypted.exitCode, 0, encrypted.stderr);
    const command = operation === "encrypt"
      ? "gpg --batch --passphrase secret -c -o /blocked /input"
      : "gpg --batch --passphrase secret -d -o /blocked /encrypted";
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /EISDIR|directory/);
    assert.equal(Buffer.from(await readFuseFile(shell.fs, "/blocked/keep")).toString(), "preserve");
  } finally { await shell.dispose(); }
});
