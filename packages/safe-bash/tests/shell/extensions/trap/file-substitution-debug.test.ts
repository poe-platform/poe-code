import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../../../src/commands/basic.js";
import { streamCommands } from "../../../../src/commands/streams.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";
import { Shell } from "../../../../src/shell/shell.js";

// Expected GNU Bash output; reference commands are not run by the tests.
const cases = [
  ["file shortcut retains only the outer DEBUG events",
    `echo data >in; set -T; trap 'echo progress' DEBUG; v=$(<in); trap - DEBUG; echo "[$v]"`,
    "progress\nprogress\n[data]\n"],
  ["file shortcut does not publish a synthetic redirect command",
    `echo data >in; set -T; trap 'if [[ $BASH_COMMAND == "< in" ]]; then echo progress; fi' DEBUG; v=$(<in); trap - DEBUG; echo "[$v]"`,
    "[data]\n"],
  ["ordinary command substitution retains its DEBUG output",
    `echo data >in; set -T; trap 'echo progress' DEBUG; v=$(cat in); trap - DEBUG; echo "[$v]"`,
    "progress\nprogress\n[progress\ndata]\n"],
  ["ordinary redirect-only command still fires DEBUG",
    `echo data >in; set -T; trap 'if [[ $BASH_COMMAND == "< in" ]]; then echo progress; fi' DEBUG; <in; trap - DEBUG`,
    "progress\n"],
] as const;

for (const [name, source, stdout] of cases) {
  test(name, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem() });
    context.after(() => shell.dispose());
    for (const command of [...basicCommands(), ...streamCommands()]) shell.register(command);
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
