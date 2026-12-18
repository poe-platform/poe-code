import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2 behavior; wait collects the job before checking its effects.
for (const [job, output, file] of [
  ["false", "handled\n", "keep\n"],
  ["true | false", "handled\n", "keep\n"],
  ["false | true", "handled\n", "keep\n"],
  ["set -e; true | false", "handled\n", "keep\n"],
  ["set -e; { false; echo after; }", "trap\nhandled\n", ""],
  ["{ false; echo after; }", "trap\nafter\n", ""],
  ["{ true | false; echo after; }", "trap\nafter\n", ""],
  ["(false)", "trap\nhandled\n", ""],
  ["f() { false; }; f", "trap\nhandled\n", ""],
  ["true && false", "trap\nhandled\n", ""],
  ["false || false", "trap\nhandled\n", ""],
  ["((0))", "trap\nhandled\n", ""],
  ["[[ x = y ]]", "trap\nhandled\n", ""],
] as const) {
  test(`background ERR trap boundary: ${job}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, backgroundJobs: true });
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());

    const result = await shell.exec(
      `echo keep >result; set -E -o pipefail; trap 'echo trap; : >result' ERR; ${job} & wait "$!" || echo handled; echo "result=$(<result)"`,
      { stdin: "", env: { LC_ALL: "C" } },
    );

    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `${output}result=${file.trimEnd()}\n`);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/result")), file);
  });
}

// Suppression belongs to the child completion, not the caller collecting it.
test("unhandled wait and foreground pipeline still run ERR traps", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
  for (const command of basicCommands()) shell.register(command);
  t.after(() => shell.dispose());

  const result = await shell.exec(
    `set -E; trap 'echo trap' ERR; false & wait "$!"; true | false; echo after`,
    { stdin: "" },
  );

  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "trap\ntrap\nafter\n");
});
