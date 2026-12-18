import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../../../src/commands/basic.js";
import { Shell } from "../../../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../../../src/fs/memory/index.js";

// Recorded GNU Bash behavior; reference commands are not run by the tests.
const cases = [
  ["extdebug removal permits publication", "shopt -s extdebug", '[[ $BASH_COMMAND != "echo publish" ]]', "trap - DEBUG", "publish\ndone\n", 0],
  ["functrace removal persists", "set -T", 'if [[ $BASH_COMMAND == "echo publish" ]]; then exit 9; fi', "trap - DEBUG", "publish\ndone\n", 0],
  ["untraced removal restores the hidden caller", ":", 'if [[ $BASH_COMMAND == "echo publish" ]]; then exit 9; fi', "trap - DEBUG", "", 9],
  ["inherited removal survives disabling tracing", "set -T", 'if [[ $BASH_COMMAND == "echo publish" ]]; then exit 9; fi', "set +T; trap - DEBUG", "publish\ndone\n", 0],
  ["hidden caller survives enabling tracing", ":", 'if [[ $BASH_COMMAND == "echo publish" ]]; then exit 9; fi', "set -T; trap - DEBUG", "", 9],
  ["nested traced removal persists", "set -T", 'if [[ $BASH_COMMAND == "echo publish" ]]; then exit 9; fi', "source /inner", "publish\ndone\n", 0],
  ["nested untraced removal restores the hidden caller", ":", 'if [[ $BASH_COMMAND == "echo publish" ]]; then exit 9; fi', "source /inner", "", 9],
  ["replacement persists", "set -T", 'if [[ $BASH_COMMAND == "echo publish" ]]; then exit 9; fi', `trap 'if [[ $BASH_COMMAND == "echo publish" ]]; then echo replaced; fi' DEBUG`, "replaced\npublish\ndone\n", 0],
  ["ignored replacement persists", "set -T", 'if [[ $BASH_COMMAND == "echo publish" ]]; then exit 9; fi', "trap '' DEBUG", "publish\ndone\n", 0],
] as const;

for (const [name, options, action, input, stdout, exitCode] of cases) {
  test(`sourced DEBUG: ${name}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/setup", new TextEncoder().encode(input));
    await writeFuseFile(fs, "/inner", new TextEncoder().encode("trap - DEBUG"));
    const shell = new Shell({ fs });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`${options}; trap '${action}' DEBUG; source /setup; echo publish; echo done`);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, exitCode);
  });
}
