import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createStandardCommands } from "../../src/commands/index.js";
import { createSshCommands } from "../../src/commands/ssh/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published SSHSIG signs every file inside command substitution", async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  for (const command of [...createStandardCommands(), ...createSshCommands()]) commands.register(command);
  const shell = new Shell({ fs, commands });
  try {
    assert.equal((await shell.exec("ssh-keygen -q -N '' -f /key")).exitCode, 0);
    await writeFuseFile(fs, "/first", new TextEncoder().encode("first"));
    await writeFuseFile(fs, "/second", new TextEncoder().encode("second"));
    const result = await shell.exec("out=$(ssh-keygen -q -Y sign -f /key -n file /first /second); printf '%s' \"$out\"");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    for (const file of ["first", "second"]) {
      assert.ok((await readFuseFile(fs, `/${file}.sig`)).length > 0);
      const verified = await shell.exec(`cat /${file} | ssh-keygen -Y check-novalidate -n file -s /${file}.sig`);
      assert.equal(verified.exitCode, 0, verified.stderr);
      assert.ok(verified.stdout.startsWith('Good "file" signature with ED25519 key SHA256:'), verified.stdout);
    }
    const missingNamespace = await shell.exec("out=$(ssh-keygen -Y sign -f /key /first); status=$?; printf '%s:%s' \"$status\" \"$out\"");
    assert.equal(missingNamespace.stdout, "1:");
  } finally { await shell.dispose(); }
});
