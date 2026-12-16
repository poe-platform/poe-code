import assert from "node:assert/strict";
import { createPrivateKey } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, statFusePath } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { createObjectBackend, opCommands } from "../../src/commands/op/index.js";

test("pinned op generates SSH keys and exports converted keys into the virtual filesystem", async () => {
  const fs = createMemoryFuseFileSystem();
  const backend = createObjectBackend({ vaults: [{ id: "vault", name: "Private" }] });
  const shell = new Shell({ fs });
  shell.use(opCommands({ backend, authorize: () => "allow" }));
  try {
    const created = await shell.exec("op item create --ssh-generate-key ed25519 --title Key");
    assert.equal(created.exitCode, 0, created.stderr);
    assert.equal(created.stdout.includes("BEGIN OPENSSH PRIVATE KEY"), false);
    assert.equal(backend.snapshot().items?.length, 1);
    const exported = await shell.exec("op read 'op://Private/Key/private_key?ssh-format=pkcs8' --out-file /key.pem");
    assert.equal(exported.exitCode, 0, exported.stderr);
    assert.equal(exported.stdout, "/key.pem\n");
    assert.equal(createPrivateKey(Buffer.from(await readFuseFile(fs, "/key.pem"))).asymmetricKeyType, "ed25519");
    assert.equal((await statFusePath(fs, "/key.pem")).mode! & 0o777, 0o600);
    const failed = await shell.exec("op read 'op://Private/Key/private_key?ssh-format=pkcs1'");
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.stdout, "");
  } finally { await shell.dispose(); }
});
