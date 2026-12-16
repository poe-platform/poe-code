import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { opensslCommands } from "../../src/commands/openssl/index.js";

test("published OpenSSL enc preserves parameters and binary VFS output through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(opensslCommands());
  try {
    const args = "-aes-192-cbc -k password -S 0102030405060708 -md sha512 -pbkdf2 -iter 10";
    const result = await shell.exec(`openssl enc ${args} -p -out /cipher`, { stdin: "hello\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "salt=0102030405060708\nkey=2C06B3A9E55A6258A9BCFE52655486780E3AF03287821518\niv =2A77D9A2F5564FE4D2026D35A62B20DA\n");
    const ciphertext = await readFuseFile(fs, "/cipher");
    assert.equal(Buffer.from(ciphertext).toString("hex"), "0506227e3089b407b4bbf63591e8a7d7");
    const printed = await shell.exec(`openssl enc ${args} -P -out /cipher`);
    assert.equal(printed.exitCode, 0, printed.stderr);
    assert.equal(printed.stdout, result.stdout);
    assert.deepEqual(await readFuseFile(fs, "/cipher"), ciphertext);
    const substitution = await shell.exec(`for i in 1 2; do params=$(openssl enc ${args} -P); done; openssl enc -base64 -A <<< "$params"`);
    assert.equal(substitution.exitCode, 0, substitution.stderr);
    assert.equal(substitution.stdout, Buffer.from(result.stdout).toString("base64"));
    const decrypted = await shell.exec(`openssl enc ${args} -d -in /cipher`);
    assert.equal(decrypted.exitCode, 0, decrypted.stderr);
    assert.equal(decrypted.stdout, "hello\n");
    const listed = await shell.exec("openssl enc -list");
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.ok(listed.stdout.includes("-chacha20"));
    assert.ok(listed.stdout.includes("-camellia-192-cbc"));
  } finally { await shell.dispose(); }
});
