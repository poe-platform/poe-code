import assert from "node:assert/strict";
import test from "node:test";
import {readFuseDirectory, readFuseFile} from "safe-bash-contracts/filesystem";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {gpgCommands} from "../../src/commands/gpg/index.js";

test("published gpg help is informative and does not generate a key", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs});
  try {
    shell.use(gpgCommands());
    const before = await readFuseDirectory(fs, "/");
    const help = await shell.exec("gpg --help --quick-generate-key Alice");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.match(help.stdout, /Usage: gpg/);
    assert.match(help.stdout, /--output=FILE/);
    assert.deepEqual(await readFuseDirectory(fs, "/"), before);
  } finally {
    await shell.dispose();
  }
});

test("published gpg protects output files and rejects unsupported encryption controls", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs});
  try {
    shell.use(gpgCommands());
    const encrypted = await shell.exec("gpg --pinentry-mode=loopback --passphrase=secret -c --output=/encrypted", {stdin: "message"});
    assert.equal(encrypted.exitCode, 0, encrypted.stderr);
    const decrypt = "gpg --passphrase=secret -d --output=/plain /encrypted";
    assert.equal((await shell.exec(decrypt)).exitCode, 0);
    const refused = await shell.exec(decrypt);
    assert.equal(refused.exitCode, 2);
    assert.equal(refused.stdout, "");
    assert.match(refused.stderr, /exist/i);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/plain")), "message");
    const unsupported = await shell.exec("gpg -c --cipher-algo=AES128 --yes --output=/plain", {stdin: "replacement"});
    assert.equal(unsupported.exitCode, 2);
    assert.match(unsupported.stderr, /--cipher-algo/);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/plain")), "message");
    assert.equal((await shell.exec(decrypt + " --yes")).exitCode, 0);
  } finally {
    await shell.dispose();
  }
});
