import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/index.js";
import {opensslCommands} from "../../src/commands/openssl/index.js";

test("pinned openssl signs and verifies supplied digests through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(opensslCommands());
  await writeFuseFile(fs, "/message", new TextEncoder().encode("signed message\n"));
  try {
    for (const command of [
      "openssl ecparam -name prime256v1 -genkey -out /key",
      "openssl pkey -in /key -pubout -out /public",
      "openssl dgst -sha256 -binary -out /digest /message",
      "openssl dgst -sha256 -sign /key -out /signature /message",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    const verified = await shell.exec("openssl pkeyutl -verify -pubin -inkey /public -in /digest -sigfile /signature");
    assert.equal(verified.exitCode, 0, verified.stderr);
    assert.equal(verified.stdout, "Signature Verified Successfully\n");
    const signed = await shell.exec("openssl pkeyutl -inkey /key -in /digest -out /signature");
    assert.equal(signed.exitCode, 0, signed.stderr);
    const messageVerified = await shell.exec("openssl dgst -sha256 -verify /public -signature /signature /message");
    assert.equal(messageVerified.exitCode, 0, messageVerified.stderr);
    assert.equal(messageVerified.stdout, "Verified OK\n");
    const signature = await readFuseFile(fs, "/signature");
    const invalid = await shell.exec("openssl pkeyutl -sign -digest sha256 -inkey /key -in /digest -out /signature");
    assert.equal(invalid.exitCode, 1);
    assert.match(invalid.stderr, /-digest can only be used with -rawin/);
    assert.deepEqual(await readFuseFile(fs, "/signature"), signature);
  } finally { await shell.dispose(); }
});
