import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem, Shell } from "../../src/index.js";
import { expandCommands } from "../../src/commands/expand/index.js";

// GNU coreutils 9.5 getopt_long stops at the first operand when
// POSIXLY_CORRECT is present, including when its value is empty.
for (const value of ["1", ""]) {
  test(`expand treats later options as files with POSIXLY_CORRECT=${JSON.stringify(value)}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, cwd: "/", env: { POSIXLY_CORRECT: value } }).use(expandCommands());
    t.after(() => shell.dispose());
    const input = new TextEncoder().encode("a\tb\n");
    await writeFuseFile(fs, "/input", input);
    await writeFuseFile(fs, "/-i", new TextEncoder().encode("i\tx\n"));
    await writeFuseFile(fs, "/-t4", new TextEncoder().encode("t\tx\n"));

    for (const operand of ["/input", "-"]) {
      const result = await shell.exec(`expand ${operand} -i -t4 > /output`, { stdin: "a\tb\n" });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), "a       b\ni       x\nt       x\n");
    }
    const leading = await shell.exec("expand -t4 /input");
    assert.equal(leading.exitCode, 0, leading.stderr);
    assert.equal(leading.stdout, "a   b\n");
    assert.equal(leading.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/input"), input);
  });
}

test("expand continues scanning after operands when POSIXLY_CORRECT is absent", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: {} }).use(expandCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/input", new TextEncoder().encode("\ta\tb\n"));
  const result = await shell.exec("expand /input -i -t4");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "    a\tb\n");
  assert.equal(result.stderr, "");
});
