import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/shell.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {printfCommands} from "../../src/commands/printf/index.js";
import {sshCommands} from "../../src/commands/ssh/index.js";

for (const substitution of [false, true]) test(`bundled SSH hashes and fingerprints known hosts (substitution: ${substitution})`, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(sshCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const original = "host.test ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBEtkt5K1o4S9Pq9WEBNlzFTsjVk68n78rZ4uTu6Z5Gf43NeXF6ohdGkqKpId/eZQQBjZJ9xhpMK/We5CpOUmlnI= ecdsa@test\n";
  await writeFuseFile(fs, "/hosts", new TextEncoder().encode(original));
  const exec = (command: string) => shell.exec(substitution ? `out=$(${command}); status=$?; printf '%s\\n' "$out"; exit "$status"` : command);
  const hashed = await exec("ssh-keygen -H -f /hosts");
  assert.equal(hashed.exitCode, 0, hashed.stderr);
  assert.equal(hashed.stdout, "/hosts updated.\nOriginal contents retained as /hosts.old\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/hosts.old")), original);
  assert.match(new TextDecoder().decode(await readFuseFile(fs, "/hosts")), /^\|1\|/);
  const found = await exec("ssh-keygen -F host.test -l -q -f /hosts");
  assert.equal(found.exitCode, 0, found.stderr);
  assert.equal(found.stderr, "");
  assert.equal(found.stdout, "host.test ECDSA SHA256:bJcwXY+wFQu1w/dquD+LvITmib3qckC7DSGTparKTyA ecdsa@test\n");
});
