import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {opensslCommands, evalSyncOpenssl} from "../../src/commands/openssl/index.js";

test("OpenSSL help and version options use the published command", () => {
  assert.equal(evalSyncOpenssl(undefined, ["help"]), undefined);
  assert.equal(evalSyncOpenssl(undefined, ["version", "-help"]), undefined);
  assert.equal(evalSyncOpenssl(undefined, ["version", "-invalid"]), undefined);
});

test("published OpenSSL preserves extended digest and password options through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(opensslCommands());
  try {
    await writeFuseFile(fs, "/input", new TextEncoder().encode("abc"));
    await writeFuseFile(fs, "/passwords", new TextEncoder().encode("password\n"));
    const digest = await shell.exec("openssl dgst -shake128 -xoflen 7 -binary -out /digest /input");
    assert.equal(digest.exitCode, 0, digest.stderr);
    assert.equal(digest.stdout, "");
    assert.equal(Buffer.from(await readFuseFile(fs, "/digest")).toString("hex"), "5881092dd818bf");
    const mac = await shell.exec("openssl dgst -sha3-256 -mac HMAC -macopt key:secret /input");
    assert.equal(mac.exitCode, 0, mac.stderr);
    assert.equal(mac.stdout, "HMAC-SHA3-256(/input)= 7d3e435793ec9a27591d8f71cd29fae97161bebfccb46b83153a953cc406e5ee\n");
    const password = await shell.exec("openssl passwd -aixmd5 -salt salt -table -reverse -in /passwords");
    assert.equal(password.exitCode, 0, password.stderr);
    assert.equal(password.stdout, "salt$uAXZ0qUl5JrljFjP4vJfi1\tpassword\n");
    const substitution = await shell.exec('for i in 1 2; do result=$(openssl dgst -sha224 /input); done; openssl base64 -A <<< "$result"');
    assert.equal(substitution.exitCode, 0, substitution.stderr);
    assert.equal(substitution.stdout, Buffer.from("SHA2-224(/input)= 23097d223405d8228642a477bda255b32aadbce4bda0b3f7e36c9da7\n").toString("base64"));
    const help = await shell.exec("openssl version -help");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.equal(help.stdout, "");
    assert.match(help.stderr, /Usage: openssl version/);
    const invalid = await shell.exec("openssl dgst -shake128 -xoflen 0 -out /digest /input");
    assert.equal(invalid.exitCode, 1);
    assert.equal(Buffer.from(await readFuseFile(fs, "/digest")).toString("hex"), "5881092dd818bf");
  } finally {await shell.dispose();}
});
