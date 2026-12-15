import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { basicCommands } from "../../src/commands/basic.js";

// Recorded GNU Bash behavior: entering POSIX mode enables inherit_errexit;
// leaving it or setting an already-enabled POSIX option preserves shopt overrides.
for (const [options, inherited] of [
  ["set -o posix", true],
  ["shopt -so posix", true],
  ["set -o posix; set +o posix", true],
  ["set -o posix; shopt -u inherit_errexit", false],
  ["set -o posix; shopt -u inherit_errexit; set -o posix", false],
  ["set -o posix; shopt -u inherit_errexit; set +o posix; set -o posix", true],
  ["set +o posix", false],
] as const) {
  test(`command substitution errexit after ${options}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/published", new TextEncoder().encode("old\n"));
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(`${options}; set -e; x=$(false; echo bad); echo "published $x"; echo "$x" > /published`, { onState() {} });

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], inherited ? ["", "", 1] : ["published bad\n", "", 0]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/published")), inherited ? "old\n" : "bad\n");
    assert.equal(result.state?.options?.inherit_errexit ?? false, inherited);
  });
}

test("POSIX substitution errexit survives a restored shell snapshot", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());
  const enabled = await shell.exec("set -o posix; set -e", { onState() {} });
  assert.equal(enabled.exitCode, 0);
  const restored = await shell.exec('x=$(false; echo bad); echo "published $x"', { state: enabled.state });
  assert.deepEqual([restored.stdout, restored.stderr, restored.exitCode], ["", "", 1]);
});
