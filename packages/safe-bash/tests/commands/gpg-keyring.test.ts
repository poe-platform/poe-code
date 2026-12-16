import assert from "node:assert/strict";
import test from "node:test";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {gpgCommands} from "../../src/commands/gpg/index.js";

test("published gpg isolates homes and imports files plus stdin through the shell", async () => {
  const shell = new Shell({fs: createMemoryFuseFileSystem()});
  try {
    shell.use(gpgCommands());
    for (const name of ["Alice", "Bob"]) {
      const generated = await shell.exec(`HOME=/owners gpg --quick-gen-key ${name}`);
      assert.equal(generated.exitCode, 0, generated.stderr);
      const exported = await shell.exec(`HOME=/owners gpg --armor --export ${name} > /${name}`);
      assert.equal(exported.exitCode, 0, exported.stderr);
    }
    const imported = await shell.exec("GNUPGHOME=/shared gpg --import /Alice /Bob - < /Alice");
    assert.equal(imported.exitCode, 0, imported.stderr);
    assert.equal(imported.stdout, "");
    assert.equal(imported.stderr, "gpg: Total number processed: 3\ngpg:               imported: 2\ngpg:              unchanged: 1\n");
    const listed = await shell.exec("GNUPGHOME=/ignored gpg --homedir /shared --list-keys");
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.ok(listed.stdout.includes("Alice"));
    assert.ok(listed.stdout.includes("Bob"));
    assert.equal((await shell.exec("gpg --list-keys")).stdout, "");
    assert.equal((await shell.exec("gpg --homedir /shared --list-secret-keys")).stdout, "");
  } finally { await shell.dispose(); }
});
