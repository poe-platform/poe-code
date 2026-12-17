import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, statFusePath} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/shell.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {printfCommands} from "../../src/commands/printf/index.js";
import {sshCommands} from "../../src/commands/ssh/index.js";

test("bundled SSH preserves encrypted ECDSA identity through lifecycle operations and substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs}).use(sshCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const generated = await shell.exec("ssh-keygen -q -t ecdsa -b 256 -a 1 -N first -C before -f /key");
  assert.equal(generated.exitCode, 0, generated.stderr);
  assert.equal(generated.stdout, "");
  assert.equal(generated.stderr, "");
  assert.equal((await statFusePath(fs, "/key")).mode! & 0o777, 0o600);
  assert.equal((await shell.exec("ssh-keygen -q -p -a 1 -P first -N second -f /key")).exitCode, 0);
  assert.equal((await shell.exec("ssh-keygen -q -c -a 1 -P second -C after -f /key")).exitCode, 0);
  const expected = new TextDecoder().decode(await readFuseFile(fs, "/key.pub"));
  assert.ok(expected.startsWith("ecdsa-sha2-nistp256 "));
  assert.ok(expected.endsWith(" after\n"));
  const derived = await shell.exec("for i in 1 2 3; do out=$(ssh-keygen -y -P second -f /key); status=$?; done; printf '%s\\n' \"$out\"; exit \"$status\"");
  assert.equal(derived.exitCode, 0, derived.stderr);
  assert.equal(derived.stdout, expected);
  const before = await readFuseFile(fs, "/key");
  assert.equal((await shell.exec("ssh-keygen -p -P wrong -N replacement -f /key")).exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/key"), before);
});
