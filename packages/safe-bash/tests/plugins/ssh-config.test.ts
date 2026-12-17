import assert from "node:assert/strict";
import test from "node:test";
import {mkdirFusePath, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/shell.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {printfCommands} from "../../src/commands/printf/index.js";
import {sshCommands} from "../../src/commands/ssh/index.js";

for (const substitution of [false, true]) {
  test(`bundled SSH resolves virtual configuration (substitution: ${substitution})`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({fs}).use(sshCommands()).use(printfCommands());
    t.after(() => shell.dispose());
    await mkdirFusePath(fs, "/home/user/.ssh", {recursive: true});
    await writeFuseFile(fs, "/home/user/.ssh/config", new TextEncoder().encode("Host alias\n HostName real.example\n User fileuser\n Port 2222\n"));
    const before = await readFuseDirectory(fs, "/home/user/.ssh");
    const source = "ssh -G -o User=alice alias";
    const result = await shell.exec(substitution
      ? `for i in 1 2 3; do out=$(${source}); status=$?; done; printf '%s\\n' "$out"; exit "$status"`
      : source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    for (const expected of ["host alias", "user alice", "hostname real.example", "port 2222", "batchmode no"]) assert.ok(result.stdout.split("\n").includes(expected), expected);
    const query = await shell.exec(substitution ? "out=$(ssh -Q key); printf '%s\\n' \"$out\"" : "ssh -Q key");
    assert.equal(query.exitCode, 0, query.stderr);
    assert.ok(query.stdout.split("\n").includes("ssh-ed25519"));
    const bad = "ssh -G -o UnknownOption=yes alias";
    const rejected = await shell.exec(substitution ? `out=$(${bad}); status=$?; exit "$status"` : bad);
    assert.equal(rejected.exitCode, 255);
    assert.equal(rejected.stdout, "");
    assert.ok(rejected.stderr.includes("Bad configuration option"));
    assert.deepEqual(await readFuseDirectory(fs, "/home/user/.ssh"), before);
  });
}
