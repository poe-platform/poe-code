import assert from "node:assert/strict";
import test from "node:test";
import {createPrivateKey, createPublicKey} from "node:crypto";
import {readFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {opensslCommands} from "../../src/commands/openssl/index.js";

test("published OpenSSL key options preserve shell composition and virtual files", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(opensslCommands());
  try {
    const ed = await shell.exec('key=$(openssl genpkey -algorithm ED448); openssl pkey -pubout <<< "$key"');
    assert.equal(ed.exitCode, 0, ed.stderr);
    assert.equal(createPublicKey(ed.stdout).asymmetricKeyType, "ed448");
    for (const command of [
      "openssl genpkey -genparam -algorithm DH -pkeyopt group:ffdhe2048 -out /params",
      "openssl genpkey -paramfile /params -out /key",
      "openssl pkey -in /key -pubout -outform DER -out /public",
    ]) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
    }
    const key = createPrivateKey(Buffer.from(await readFuseFile(fs, "/key")));
    assert.equal(key.asymmetricKeyType, "dh");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/public")), createPublicKey(key).export({format: "der", type: "spki"}));
    const rsa = await shell.exec("openssl genrsa -3 -traditional 512");
    assert.equal(rsa.exitCode, 0, rsa.stderr);
    assert.ok(rsa.stdout.startsWith("-----BEGIN RSA PRIVATE KEY-----"));
    assert.equal(createPrivateKey(rsa.stdout).asymmetricKeyDetails?.publicExponent, 3n);
    const before = await readFuseFile(fs, "/key");
    const rejected = await shell.exec("openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_pubexp:2 -out /key");
    assert.equal(rejected.exitCode, 1);
    assert.equal(rejected.stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/key"), before);
  } finally {await shell.dispose();}
});
