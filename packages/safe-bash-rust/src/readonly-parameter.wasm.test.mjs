import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createRustWasmBash} from "./index.js";

// GNU Bash 5.3; child executable prefixes normalized to the virtual command name.
const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/readonly-parameter.json", import.meta.url), "utf8"));
for (const {name, source, stdin, stdout, stderr, exitCode} of cases) {
  test(`Rust readonly parameter assignment: ${name}`, async () => {
    const shell = await createRustWasmBash({forceNative: true, cwd: "/"});
    try {
      const result = await shell.exec(source, {stdin});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, stderr]);
      assert.equal(shell._companion, null);
    } finally {await shell.dispose();}
  });
}
