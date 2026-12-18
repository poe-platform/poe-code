import assert from "node:assert/strict";
import test from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior with LC_ALL=C; no native shell runs here.
for (const [declaration, command, expected] of [
  ["x=(old keep)", "getopts", 'declare -a x=([0]="a" [1]="keep")\n'],
  ["x=([0]=old [4]=keep)", "builtin getopts", 'declare -a x=([0]="a" [4]="keep")\n'],
  ["declare -A x=([0]=old [key]=keep)", "command getopts", 'declare -A x=([0]="a" [key]="keep" )\n'],
] as const) {
  test(`getopts publishes into its original prefix destination: ${declaration}`, async t => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    t.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const session = shell.createSession();
    const result = await session.exec(`${declaration}; x=temp ${command} a x -a; status=$?; echo "\${x[@]}"; exit "$status"`);
    assert.equal(result.stdout, "a keep\n");
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
    const state = await session.exec('declare -p x; echo "$OPTIND"');
    assert.equal(state.stdout, `${expected}2\n`);
    assert.equal(state.stderr, "");
    assert.equal(state.exitCode, 0);
  });
}
