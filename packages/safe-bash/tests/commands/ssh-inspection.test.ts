import assert from "node:assert/strict";
import test from "node:test";
import {evalSyncSshKeygen} from "../../src/commands/ssh/index.js";

test("SSH fingerprinting defers to the command that scans every public key", () => {
  const key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMBCdDXmL45/UySXCdcGS2UT5JUbDTVpyFSWZciptp01 alice\n";
  const keys = new TextEncoder().encode(key + key.replace("alice", "bob"));
  assert.equal(evalSyncSshKeygen(undefined, ["-l", "-f", "/keys"], () => keys), undefined);
});

import {createSshCommands} from "../../src/commands/ssh/index.js";
import {CommandRegistry} from "../../src/contracts/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/index.js";

test("published SSH inspection works in shell loops and preserves revocation status", async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  for (const command of createSshCommands()) commands.register(command);
  const shell = new Shell({fs, commands});
  const key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIMBCdDXmL45/UySXCdcGS2UT5JUbDTVpyFSWZciptp01 alice\n";
  await writeFuseFile(fs, "/keys", new TextEncoder().encode(key + key.replace("alice", "bob")));
  try {
    const result = await shell.exec("for i in 1 2; do ssh-keygen -l -E md5 -f /keys; done");
    assert.equal(result.exitCode, 0, result.stderr);
    const line = "256 MD5:e8:54:0c:0a:0d:11:f6:17:92:92:09:02:d1:da:0d:0e ";
    assert.equal(result.stdout, `${line}alice (ED25519)\n${line}bob (ED25519)\n`.repeat(2));
    assert.equal((await shell.exec("ssh-keygen -q -k -f /revoked /keys")).exitCode, 0);
    const revoked = await shell.exec("ssh-keygen -Q -f /revoked /keys");
    assert.equal(revoked.exitCode, 1);
    assert.equal(revoked.stdout, "/keys (alice): REVOKED\n/keys (bob): REVOKED\n");
  } finally {await shell.dispose();}
});
