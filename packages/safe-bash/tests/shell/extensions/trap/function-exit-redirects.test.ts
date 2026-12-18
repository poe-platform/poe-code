import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Recorded GNU Bash behavior, including the distinction between errexit and exit.
for (const [name, body, call, stdout, files, exitCode] of [
  ["errexit restores the invocation redirect", "{ echo record; false; }", "f > /records", "rollback\n", { "/records": "record\n" }, 1],
  ["errexit retains the body redirect", "{ echo record; false; } > /records", "f", "", { "/records": "record\nrollback\n" }, 1],
  ["explicit exit retains the invocation redirect", "{ echo record; exit 7; }", "f > /records", "", { "/records": "record\nrollback\n" }, 7],
  ["explicit exit retains the body redirect", "{ echo record; exit 7; } > /records", "f", "", { "/records": "record\nrollback\n" }, 7],
  ["normal return restores the invocation redirect", "{ echo record; }", "f > /records", "rollback\n", { "/records": "record\n" }, 0],
  ["normal return restores the body redirect", "{ echo record; } > /records", "f", "rollback\n", { "/records": "record\n" }, 0],
  ["errexit restores the call over the body redirect", "{ echo record; false; } > /records", "f > /invocation", "rollback\n", { "/records": "record\n", "/invocation": "" }, 1],
  ["explicit exit retains the body over the call redirect", "{ echo record; exit 7; } > /records", "f > /invocation", "", { "/records": "record\nrollback\n", "/invocation": "" }, 7],
  ["nested errexit restores the nearest call redirect", "{ g(){ echo record; false; }; g > /records; }", "f > /invocation", "", { "/records": "record\n", "/invocation": "rollback\n" }, 1],
  ["nested body redirect yields to the outer call on errexit", "{ g(){ echo record; false; } > /records; g; }", "f > /invocation", "rollback\n", { "/records": "record\n", "/invocation": "" }, 1],
] as const) {
  test(name, async context => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`trap 'echo rollback' EXIT; set -e; f() ${body}; ${call}`);
    assert.equal(result.exitCode, exitCode);
    assert.equal(result.stderr, "");
    for (const [path, contents] of Object.entries(files)) {
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), contents, path);
    }
    assert.equal(result.stdout, stdout);
  });
}
