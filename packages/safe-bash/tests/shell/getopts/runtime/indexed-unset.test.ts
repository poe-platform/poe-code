import assert from "node:assert/strict";
import { test } from "node:test";
import { runtimeSetup } from "./helpers.js";

for (const [args, firstIndex, secondIndex] of [
  ["-a -b payload", 2, 4],
  ["-ab payload", 1, 3],
] as const) {
  test(`unsetting scalar OPTIND[0] restarts getopts with ${args}`, async () => {
    const { shell } = runtimeSetup();
    try {
      const result = await shell.exec(`
set -- ${args}
getopts ab: flag
unset 'OPTIND[0]'
echo "before=\${OPTIND-missing}"
getopts ab: flag
echo "$? $flag [$OPTARG] $OPTIND"
getopts ab: flag
echo "$? $flag [$OPTARG] $OPTIND"
`);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, `before=missing\n0 a [] ${firstIndex}\n0 b [payload] ${secondIndex}\n`);
    } finally { await shell.dispose(); }
  });
}

test("unsetting a nonexistent scalar OPTIND slot preserves the getopts cluster position", async () => {
  const { shell } = runtimeSetup();
  try {
    const result = await shell.exec(`
set -- -ab payload
getopts ab: flag
unset 'OPTIND[1]'
echo "before=$OPTIND"
getopts ab: flag
echo "$? $flag [$OPTARG] $OPTIND"
`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "shell: line 4: unset: OPTIND: not an array variable\n");
    assert.equal(result.stdout, "before=1\n0 b [payload] 3\n");
  } finally { await shell.dispose(); }
});
