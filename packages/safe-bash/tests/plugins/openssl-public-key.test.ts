import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/index.js";
import {opensslCommands} from "../../src/commands/openssl/index.js";

test("pinned openssl encrypts, decrypts and verifies PSS through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(opensslCommands());
  const message = new Uint8Array([0, 255, 65, 10]);
  await writeFuseFile(fs, "/message", message);
  try {
    for (const command of [
      "openssl genrsa -out /key 1024",
      "openssl pkey -in /key -pubout -out /public",
      "openssl pkey -in /key -outform DER -out /der",
      "openssl pkeyutl -encrypt -pubin -inkey /public -in /message -out /cipher -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256",
      "openssl pkeyutl -decrypt -inkey /key -in /cipher -out /plain -pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256",
      "openssl dgst -sha256 -keyform DER -sign /der -sigopt rsa_padding_mode:pss -sigopt rsa_pss_saltlen:0 -out /signature /message",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, `${command}: ${result.stderr}`);
      assert.equal(result.stdout, "");
    }
    assert.deepEqual(await readFuseFile(fs, "/plain"), message);
    const verified = await shell.exec("openssl dgst -sha256 -verify /public -signature /signature -sigopt rsa_padding_mode:pss /message");
    assert.equal(verified.exitCode, 0, verified.stderr);
    assert.equal(verified.stdout, "Verified OK\n");
    await writeFuseFile(fs, "/cipher", new Uint8Array([1]));
    const rejected = await shell.exec("openssl pkeyutl -decrypt -inkey /key -in /cipher -out /plain -pkeyopt rsa_padding_mode:oaep");
    assert.equal(rejected.exitCode, 1);
    assert.deepEqual(await readFuseFile(fs, "/plain"), message);
  } finally {await shell.dispose();}
});

test("pinned openssl derives HKDF bytes into a shell pipeline", async () => {
  const shell = new Shell({fs: createMemoryFuseFileSystem()}).use(opensslCommands());
  try {
    const result = await shell.exec(`openssl pkeyutl -kdf HKDF -kdflen 42 -pkeyopt md:sha256 -pkeyopt hexkey:${"0b".repeat(22)} -pkeyopt hexsalt:000102030405060708090a0b0c -pkeyopt hexinfo:f0f1f2f3f4f5f6f7f8f9 | openssl base64 -A`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, Buffer.from("3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865", "hex").toString("base64"));
    assert.equal(result.stderr, "");
  } finally {await shell.dispose();}
});
