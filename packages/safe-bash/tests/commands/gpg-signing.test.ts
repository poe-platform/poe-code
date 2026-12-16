import assert from "node:assert/strict";
import test from "node:test";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {gpgCommands} from "../../src/commands/gpg/index.js";

test("published gpg signs and verifies self-contained messages through the shell", async () => {
  const shell = new Shell({fs: createMemoryFuseFileSystem()});
  try {
    shell.use(gpgCommands());
    const missing = await shell.exec("gpg --sign", {stdin: "message"});
    assert.equal(missing.exitCode, 2);
    assert.equal(missing.stdout, "");
    const key = await shell.exec("gpg --quick-generate-key Signer");
    assert.equal(key.exitCode, 0, key.stderr);
    for (const flags of ["--sign --armor --textmode", "--clearsign"]) {
      const signed = await shell.exec(`gpg ${flags}`, {stdin: "signed message\n- dash\n"});
      assert.equal(signed.exitCode, 0, signed.stderr);
      const verified = await shell.exec("gpg --verify --status-fd=2", {stdin: signed.stdout});
      assert.equal(verified.exitCode, 0, verified.stderr);
      assert.equal(verified.stdout, "");
      assert.match(verified.stderr, /GOODSIG/);
    }
  } finally { await shell.dispose(); }
});
