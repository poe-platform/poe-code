import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { basicCommands } from "../../src/commands/basic.js";

// Recorded GNU Bash 5.2.21 results: process substitutions inherit errexit,
// while ordinary command substitutions clear it by default.
for (const [script, stdout, exitCode, published] of [
  ['set -e; read x < <(false; echo published); echo "$x"', "", 1, "old\n"],
  ['set -e; read x < <(false; echo bad > /published; echo published); echo "$x"', "", 1, "old\n"],
  ['set +e; read x < <(false; echo bad > /published; echo published); echo "$x"', "published\n", 0, "bad\n"],
  ['set -e; echo payload > >(false; echo bad > /published); echo parent', "parent\n", 0, "old\n"],
  ['set -e; x=$(false; echo bad > /published; echo published); echo "$x"', "published\n", 0, "bad\n"],
] as const) {
  test(`substitution errexit: ${script}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/published", new TextEncoder().encode("old\n"));
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(script);

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [stdout, "", exitCode]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/published")), published);
  });
}
