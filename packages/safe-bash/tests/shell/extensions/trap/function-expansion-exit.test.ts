import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash behavior; reference commands are not run by the tests.
for (const [name, functions, exitCode, diagnostic, batch, item] of [
  ["required value", 'f(){ echo "${missing:?required}"; };', 127, "missing: required", "failed\n", "ready\n"],
  ["nested required value", 'g(){ echo "${missing:?required}"; }; f(){ g item.state; };', 127, "missing: required", "failed\n", "ready\n"],
  ["nounset", 'f(){ set -u; echo "$missing"; };', 127, "missing: unbound variable", "failed\n", "ready\n"],
  ["explicit exit", 'f(){ exit 7; };', 7, "", "pending\n", "failed\n"],
  ["nested explicit exit", 'g(){ exit 7; }; f(){ g item.state; };', 7, "", "pending\n", "failed\n"],
] as const) {
  test(`EXIT cleanup uses the correct positional arguments after ${name}`, async context => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/" });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`set -- batch.state; echo pending >batch.state; echo ready >item.state; trap 'echo failed >"$1"' EXIT; ${functions} f item.state; echo unreachable`);
    assert.equal(result.stdout, "");
    assert.equal(result.exitCode, exitCode);
    if (diagnostic) assert.ok(result.stderr.includes(diagnostic), result.stderr);
    else assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/batch.state")), batch);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/item.state")), item);
  });
}
