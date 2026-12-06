import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";

test("native Wasm declaration listings share attributes and assigned-state rendering", async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const [source, expected] of [
      ['declare -irx z_number=7; export -p', 'declare -irx z_number="7"'],
      ['declare -ax z_array=([2]="two words"); export -p', 'declare -ax z_array=([2]="two words")'],
      ['declare -ar z_unset; readonly -p', 'declare -ar z_unset'],
      ['declare -nr z_ref=z_target; readonly -p', 'declare -nr z_ref="z_target"'],
      ['readonly -p z_value=changed; declare -p z_value', 'declare -r z_value="changed"'],
      ["sh -c 'declare -ax z_array=(2 3); export -p'", 'export -a z_array=([0]="2" [1]="3")'],
      ['declare z_plain=plain; declare -rx z_marked=marked; declare -rp', 'declare -rx z_marked="marked"'],
      ['declare -r z_read=r; declare -x z_export=x; declare -rx z_both=rx; declare -rxp', 'declare -rx z_both="rx"\ndeclare -x z_export="x"\ndeclare -r z_read="r"'],
      ['declare -l z_lower=L; declare -u z_upper=u; declare -ulp', 'declare -l z_lower="l"\ndeclare -u z_upper="U"'],
      ['declare z_plain=plain; declare -r z_read=r; declare -r +r -p', 'declare -r z_read="r"'],
    ]) {
      const result = await shell.exec(source);
      assert.deepEqual([result.exitCode, result.stderr], [0, ""], source);
      assert.deepEqual(result.stdout.split("\n").filter(line => line.includes(" z_")), expected.split("\n"), source);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
