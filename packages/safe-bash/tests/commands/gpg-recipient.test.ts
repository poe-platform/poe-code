import assert from "node:assert/strict";
import test from "node:test";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {gpgCommands} from "../../src/commands/gpg/index.js";

test("published gpg encrypts and decrypts a recipient message through the shell", async () => {
  const shell = new Shell({fs: createMemoryFuseFileSystem()});
  try {
    shell.use(gpgCommands());
    const key = await shell.exec("gpg --quick-generate-key Recipient");
    assert.equal(key.exitCode, 0, key.stderr);
    const encrypted = await shell.exec("gpg -e -r Recipient --armor", {stdin: "recipient payload\n"});
    assert.equal(encrypted.exitCode, 0, encrypted.stderr);
    const decrypted = await shell.exec("gpg -d", {stdin: encrypted.stdout});
    assert.equal(decrypted.exitCode, 0, decrypted.stderr);
    assert.equal(decrypted.stdout, "recipient payload\n");
  } finally { await shell.dispose(); }
});
