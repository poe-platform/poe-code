import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2.21, LC_ALL=C: redefining eval in POSIX mode
// produces no stdout and exits with status 2 before invoking either body.
for (const [prefix, name, rejected] of [
  ["set -o posix;", "eval", true],
  ["shopt -so posix;", "eval", true],
  ["set -o posix;", "export", true],
  ["set -o posix;", "ordinary", false],
  ["", "eval", false],
  ["set -o posix; set +o posix;", "eval", false],
] as const) {
  test(`function admission: ${prefix} ${name}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/published", new TextEncoder().encode("old\n"));
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(`${prefix} ${name}(){ echo replaced; echo new > /published; }; ${name} 'echo real'`);

    assert.deepEqual([result.stdout, result.exitCode], rejected ? ["", 2] : ["replaced\n", 0]);
    if (rejected) assert.ok(result.stderr.includes(`\`${name}': is a special builtin`));
    else assert.equal(result.stderr, "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/published")), rejected ? "old\n" : "new\n");
  });
}
