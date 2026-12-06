import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test, {before, after} from "node:test";
import {createRustWasmBash} from "./index.js";

let shell;
before(async () => { shell = await createRustWasmBash({forceNative: true, cwd: "/"}); });
after(async () => { await shell?.dispose(); });

for (const fixture of ["strtonum", "comparisons", "numbers", "arithmetic", "nonfinite", "bitwise", "integer", "formats"]) {
  const cases = JSON.parse(readFileSync(new URL(`../../safe-bash-command-awk/tests/${fixture}.json`, import.meta.url), "utf8"));
  for (const {name, program, stdin, stdout} of cases) {
    test(`Rust awk ${fixture}: ${name}`, async () => {
      const source = `awk '${program.replaceAll("'", "'\\''")}'`;
      const result = await shell.exec(source, {stdin});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
      assert.equal(shell._companion, null);
    });
  }
}
