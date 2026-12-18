import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash behavior; reference commands are not run by the tests.
for (const [name, functions, invocation, stdout, exitCode] of [
  ["one local frame", "process(){ local report=stage; false; };", "process child", "failed=batch job=child\n", 1],
  ["nested local frames", "run(){ local report=item; process child; }; process(){ local report=stage; false; };", "run parent", "failed=batch job=child\n", 1],
  ["three local frames", "run(){ local report=item; stage middle; }; stage(){ local report=step; process child; }; process(){ local report=stage; false; };", "run parent", "failed=batch job=child\n", 1],
  ["distinct local names", "run(){ local report=item; process child; }; process(){ local detail=stage; false; };", "run parent", "failed=batch job=child\n", 1],
  ["array local frames", "report=(batch batch2); run(){ local -a report=(item item2); process child; }; process(){ local -a report=(stage stage2); false; };", "run parent", "failed=batch job=child\n", 1],
  ["explicit exit retains locals", "run(){ local report=item; process child; }; process(){ local report=stage; exit 9; };", "run parent", "failed=stage job=child\n", 9],
] as const) {
  test(`EXIT variable scope: ${name}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`set -e; report=batch; trap 'echo "failed=$report job=$1"' EXIT; ${functions} ${invocation}`);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, exitCode);
  });
}
