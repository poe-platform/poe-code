import assert from "node:assert/strict";
import test from "node:test";
import { X509Certificate } from "node:crypto";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { opensslCommands } from "../../src/commands/openssl/index.js";

test("openssl signs a piped CSR through the shell's published command adapter", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(opensslCommands());
  try {
    const ca = await shell.exec("openssl req -new -x509 -newkey ed25519 -subj /CN=Root -keyout /ca.key -out /ca.pem");
    assert.equal(ca.exitCode, 0, ca.stderr);
    const signed = await shell.exec("openssl req -new -newkey ed25519 -subj /CN=leaf | openssl x509 -req -CA /ca.pem -CAkey /ca.key -set_serial 42 -out /leaf.pem");
    assert.equal(signed.exitCode, 0, signed.stderr);
    const leaf = new X509Certificate(await readFuseFile(fs, "/leaf.pem"));
    const root = new X509Certificate(await readFuseFile(fs, "/ca.pem"));
    assert.ok(leaf.verify(root.publicKey));
    assert.equal(leaf.serialNumber, "2A");
    const issuer = await shell.exec("openssl x509 -in /leaf.pem -noout -issuer -nameopt RFC2253");
    assert.equal(issuer.exitCode, 0, issuer.stderr);
    assert.equal(issuer.stdout, "issuer=CN=Root\n");
  } finally { await shell.dispose(); }
});
