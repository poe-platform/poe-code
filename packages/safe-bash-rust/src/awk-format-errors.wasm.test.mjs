import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const [format, values, message] of [
  ["%d %d", "1", "not enough arguments for format"],
  ["%*d", "1", "not enough arguments for format"],
  ["%.*f", "1", "not enough arguments for format"],
  ["%*d", 'strtonum("-inf"),1', "excessive format width or precision"],
  ["%999999999999999999999999d", "1", "excessive format width or precision"],
]) {
  test(`native awk format errors: ${format} ${values}`, async () => {
    const shell = new RustWasmBash({forceNative: true, cwd: "/"});
    try {
      const result = await shell.exec(`awk 'BEGIN{print "before";printf "${format}",${values};print "after"}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [2, "before\n", `awk: ${message}\n`]);
      assert.equal(shell._companion, null);
    } finally {await shell.dispose();}
  });
}
