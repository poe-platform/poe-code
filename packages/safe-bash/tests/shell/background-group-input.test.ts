import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

const body = 'read x; { read y; echo "child=$y"; } & wait "$!"; read z; echo "parent=$z";';

// Recorded GNU Bash behavior; wait makes the shared input cursor deterministic.
for (const [name, source, stdout] of [
  ["redirected brace group", `{ ${body} } <input`, "child=b\nparent=\n"],
  ["nested brace group", `{ { ${body} }; } <input`, "child=b\nparent=\n"],
  ["redirected subshell", `( ${body} ) <input`, "child=b\nparent=\n"],
  ["function inside redirected group", `f() { ${body} }; { f; } <input`, "child=b\nparent=\n"],
  ["redirected function body", `f() { ${body} } <input; f`, "child=b\nparent=\n"],
  ["redirected function call", `f() { ${body} }; f <input`, "child=\nparent=b\n"],
  ["default input", `{ ${body} }`, "child=\nparent=b\n"],
  ["persistent exec input", `exec <input; { ${body} }`, "child=\nparent=b\n"],
  ["nested output redirection", '{ read x; { { read y; echo "child=$y"; } & wait "$!"; } 2>/dev/null; read z; echo "parent=$z"; } <input', "child=\nparent=b\n"],
  ["child input override", '{ read x; { read y; echo "child=$y"; } </dev/null & wait "$!"; read z; echo "parent=$z"; } <input', "child=\nparent=b\n"],
] as const) {
  test(`background input: ${name}`, async t => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input", new TextEncoder().encode("a\nb\n"));
    const shell = new Shell({ fs, backgroundJobs: true });
    for (const command of basicCommands()) shell.register(command);
    t.after(() => shell.dispose());

    const result = await shell.exec(source, { stdin: "a\nb\n", env: { LC_ALL: "C" } });

    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, stdout);
  });
}
