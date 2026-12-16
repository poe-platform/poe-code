import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "safe-bash-contracts/filesystem";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {gpgCommands} from "../../src/commands/gpg/index.js";

test("published gpg routes verification status through shell stderr redirection", async () => {
  const signer = new Shell({fs: createMemoryFuseFileSystem()});
  const fs = createMemoryFuseFileSystem();
  const verifier = new Shell({fs});
  try {
    signer.use(gpgCommands());
    verifier.use(gpgCommands());
    const generated = await signer.exec("gpg --quick-generate-key Signer");
    assert.equal(generated.exitCode, 0, generated.stderr);
    const signed = await signer.exec("gpg --armor --detach-sign", {stdin: "message"});
    assert.equal(signed.exitCode, 0, signed.stderr);
    await writeFuseFile(fs, "/signature", new TextEncoder().encode(signed.stdout));
    const command = "gpg --status-fd=2 --verify /signature - 2>/status";
    const missing = await verifier.exec(command, {stdin: "message"});
    assert.equal(missing.exitCode, 2);
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "");
    const missingStatus = new TextDecoder().decode(await readFuseFile(fs, "/status"));
    assert.match(missingStatus, /\[GNUPG:\] ERRSIG /);
    assert.match(missingStatus, /\[GNUPG:\] NO_PUBKEY /);
    assert.doesNotMatch(missingStatus, /BAD signature|GOODSIG|VALIDSIG/);

    const publicKey = await signer.exec("gpg --armor --export");
    assert.equal(publicKey.exitCode, 0, publicKey.stderr);
    const imported = await verifier.exec("gpg --import", {stdin: publicKey.stdout});
    assert.equal(imported.exitCode, 0, imported.stderr);
    const good = await verifier.exec(command, {stdin: "message"});
    assert.equal(good.exitCode, 0);
    assert.equal(good.stdout, "");
    assert.equal(good.stderr, "");
    const goodStatus = new TextDecoder().decode(await readFuseFile(fs, "/status"));
    assert.match(goodStatus, /\[GNUPG:\] GOODSIG /);
    assert.match(goodStatus, /\[GNUPG:\] VALIDSIG /);

    const bad = await verifier.exec(command, {stdin: "tampered"});
    assert.equal(bad.exitCode, 1);
    assert.equal(bad.stdout, "");
    assert.equal(bad.stderr, "");
    assert.match(new TextDecoder().decode(await readFuseFile(fs, "/status")), /\[GNUPG:\] BADSIG /);
  } finally {
    await signer.dispose();
    await verifier.dispose();
  }
});
