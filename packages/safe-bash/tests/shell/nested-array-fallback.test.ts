import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash 5.2.21 behavior with LC_ALL=C.
for (const [name, expansion, expected] of [
  ["nested unquoted fallback", "${x:-${a[@]}}", "<first second>\n"],
  ["top-level array", "${a[@]}", "<first>\n<second>\n"],
  ["quoted fallback", '"${x:-${a[@]}}"', "<first>\n<second>\n"],
] as const) {
  test(name, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } });
    for (const command of basicCommands()) shell.register(command);
    context.after(() => shell.dispose());
    const result = await shell.exec(`a=(first second); IFS=:; printf '<%s>\\n' ${expansion}; printf '<%s>\\n' "\${a[@]}" "$IFS" "\${x-unset}" >&2`);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "<first>\n<second>\n<:>\n<unset>\n");
    assert.equal(result.exitCode, 0);
  });
}
