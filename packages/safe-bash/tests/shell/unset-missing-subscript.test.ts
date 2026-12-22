import assert from "node:assert/strict";
import test from "node:test";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.3 behavior: an absent target skips subscript evaluation.
for (const [declaration, expected] of [
  ["unset cache", "0 0 next first\n"],
  ["declare -a cache", "0 1 next second\n"],
  ["cache=(old)", "0 1 next second\n"],
  ["cache=old", "0 1 next second\n"],
] as const) {
  test(`unset subscript side effects with ${declaration}`, async t => {
    const { shell } = setup();
    t.after(() => shell.dispose());
    const result = await shell.exec(
      `jobs=(first second); ${declaration}; i=0; unset 'cache[i++]'; say "$? $i next \${jobs[i]}"`,
    );
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}
