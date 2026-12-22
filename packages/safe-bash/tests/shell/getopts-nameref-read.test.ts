import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// GNU Bash keeps the scanner separate from OPTIND for read through a nameref.
for (const [assignment, visibleIndex, expected] of [
  ["read cursor <<< 4", "4", "0 [b] [payload] 4"],
  ["read cursor <<< 1", "1", "0 [b] [payload] 4"],
  ["read OPTIND <<< 4", "4", "0 [c] [] 5"],
  ["read OPTIND <<< 1", "1", "0 [a] [] 2"],
  ["cursor=4", "4", "0 [c] [] 5"],
  ["declare -n outer=cursor; read outer <<< 4", "4", "0 [b] [payload] 4"],
  ["read -u 0 cursor <<< 4", "4", "0 [b] [payload] 4"],
  ["read -u 0 OPTIND <<< 4", "4", "0 [c] [] 5"],
] as const) {
  test(`getopts scanner after ${assignment}`, async context => {
    const { shell } = setup({ env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`
      set -- -a -b payload -c
      declare -n cursor=OPTIND
      getopts ab:c first
      ${assignment}
      say "read=$? index=$OPTIND"
      getopts ab:c flag
      say "$? [$flag] [\${OPTARG-}] $OPTIND"
    `);
    assert.equal(result.stdout, `read=0 index=${visibleIndex}\n${expected}\n`);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
