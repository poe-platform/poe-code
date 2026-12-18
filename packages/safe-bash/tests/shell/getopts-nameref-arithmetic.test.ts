import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded with GNU Bash 5.2.21, LC_ALL=C.
for (const [assignment, expected] of [
  ["((cursor=1))", "b [payload] 4"],
  ['let "cursor=1"', "b [payload] 4"],
  [': "$((cursor=1))"', "b [payload] 4"],
  ["((cursor-=1))", "b [payload] 4"],
  ["declare -n outer=cursor; ((outer=1))", "b [payload] 4"],
  ["((OPTIND=1))", "a [] 2"],
  ["cursor=1", "a [] 2"],
  ["((cursor=1, OPTIND=1))", "a [] 2"],
] as const) {
  test(`getopts scanner after ${assignment}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      set -- -a -b payload
      getopts ab: flag
      declare -n cursor=OPTIND
      ${assignment}
      say "before=$OPTIND"
      getopts ab: flag
      say "$flag [$OPTARG] $OPTIND"
    `);
    assert.equal(result.stdout, `before=1\n${expected}\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
