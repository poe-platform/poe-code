import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/shell.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {printfCommands} from "../../src/commands/printf/index.js";
import {evalSyncSshKeygen, sshCommands} from "../../src/commands/ssh/index.js";

test("keygen fast path defers environment-dependent paths to the command", () => {
  for (const args of [["-y"], ["-y", "-f", "~/.ssh/id_ed25519"]]) {
    let reads = 0;
    assert.equal(evalSyncSshKeygen(undefined, args, () => {reads++; return undefined;}), undefined);
    assert.equal(reads, 0);
  }
});

test("bundled keygen honors the virtual identity in direct calls and repeated substitutions", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs, env: {HOME: "/users/alice", USER: "alice", HOSTNAME: "workstation"}})
    .use(sshCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const generated = await shell.exec('ssh-keygen -qted25519 -N ""');
  assert.equal(generated.exitCode, 0, generated.stderr);
  assert.equal(generated.stdout, "");
  assert.equal(generated.stderr, "");
  const expected = new TextDecoder().decode(await readFuseFile(fs, "/users/alice/.ssh/id_ed25519.pub"));
  assert.ok(expected.endsWith(" alice@workstation\n"));
  // A competing fallback key must never win the substitution optimization.
  assert.equal((await shell.exec('ssh-keygen -q -f /home/user/.ssh/id_ed25519 -C wrong -N ""')).exitCode, 0);
  for (const args of ["-y", "-qyf/users/alice/.ssh/id_ed25519", "-y -f '~/.ssh/id_ed25519'"]) {
    const source = `ssh-keygen ${args}`;
    const direct = await shell.exec(source);
    const substitution = await shell.exec(`for i in 1 2 3; do out=$(${source}); status=$?; done; printf '%s\\n' "$out"; exit "$status"`);
    for (const result of [direct, substitution]) {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected);
      assert.equal(result.stderr, "");
    }
  }
});
