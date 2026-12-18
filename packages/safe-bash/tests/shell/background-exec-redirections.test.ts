import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

// Expected output follows GNU Bash 5.2.21; wait orders child and parent I/O.
for (const [name, source, stdout, file] of [
  [
    "output descriptor",
    'exec 3>o; echo child >&3 & wait "$!"; echo "status=$?"; echo parent >&3; echo "$(<o)"',
    "status=0\nchild\nparent\n",
    "child\nparent\n",
  ],
  [
    "standard output",
    'exec >o; echo child & wait "$!"; echo "status=$?"; echo parent',
    "",
    "child\nstatus=0\nparent\n",
  ],
  [
    "input descriptor with a shared cursor surviving wait",
    'printf "first\\nsecond\\n" >o; exec 3<o; { read -r -u3 line; echo "child=$line"; } & wait "$!"; echo "status=$?"; read -r -u3 line; echo "parent=$line"; exec 3<&-',
    "child=first\nstatus=0\nparent=second\n",
    "first\nsecond\n",
  ],
] as const) {
  test(`background list inherits pending exec redirection: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs, backgroundJobs: true });
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());

    const result = await shell.exec(source, { stdin: "", env: { LC_ALL: "C" } });

    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, stdout);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/o")), file);
  });
}
