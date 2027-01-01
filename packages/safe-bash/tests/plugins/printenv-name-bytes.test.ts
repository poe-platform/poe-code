import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { basicCommands } from "../../src/commands/basic.js";
import { executionCommands } from "../../src/commands/execution.js";
import { printenvCommands } from "../../src/commands/printenv/index.js";

// Recorded GNU coreutils 9.4: these names are absent, not aliases for U+FFFD.
for (const octal of ["\\377", "\\200", "\\300\\200"]) {
 for (const option of ["", "-0", "--null --", "--"]) {
  test(`published printenv selects exact bytes through env/printf: ${octal}, ${option}`, async () => {
   const fs = createMemoryFuseFileSystem();
   const env = { A: "parent", "�": "parent-decoy" };
   const shell = new Shell({ fs, env }).use(printenvCommands());
   for (const command of basicCommands()) shell.commands.register(command);
   for (const command of executionCommands(() => { throw new Error("expected shell invocation"); })) shell.commands.register(command);
   const assignments = String.raw`'�=decoy' '��=double' 'café=unicode' A=plain EMPTY= RAW="$(printf '\377')"`;
   const delimiter = option.includes("0") || option.includes("null") ? 0 : 10;
   try {
    for (const mixed of [false, true]) {
     const operands = `${mixed ? "A " : ""}"$(printf '${octal}')"${mixed ? " RAW EMPTY" : ""}`;
     const result = await shell.exec(`env ${assignments} printenv ${option} ${operands}`);
     assert.equal(result.exitCode, 1, result.stderr);
     assert.equal(result.stderr, "");
     assert.deepEqual([...result.stdoutBytes], mixed ? [112, 108, 97, 105, 110, delimiter, 0xff, delimiter, delimiter] : []);
     const recovery = await shell.exec(`env ${assignments} printenv '�' '��' café A EMPTY RAW`);
     assert.equal(recovery.exitCode, 0, recovery.stderr);
     assert.equal(recovery.stderr, "");
     assert.deepEqual([...recovery.stdoutBytes], [...new TextEncoder().encode("decoy\ndouble\nunicode\nplain\n\n"), 0xff, 10]);
     const parent = await shell.exec("printenv A '�'");
     assert.deepEqual([parent.exitCode, parent.stdout, parent.stderr], [0, "parent\nparent-decoy\n", ""]);
     assert.deepEqual(env, { A: "parent", "�": "parent-decoy" });
    }
   } finally {
    await shell.dispose();
    await fs.destroy();
   }
  });
 }
}
