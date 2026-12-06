import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import test from "node:test";
import {createRustWasmBash} from "./index.js";

// Expected output from GNU Bash 5.3.
const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/named-shell-options.json", import.meta.url), "utf8"));
for (const {name, source, stdout, stderr, exitCode} of cases) {
  test(`Rust named shell options: ${name}`, async () => {
    const shell = await createRustWasmBash({forceNative: true, cwd: "/"});
    try {
      const result = await shell.exec(source);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [exitCode, stdout, stderr]);
      assert.equal(shell._companion, null);
    } finally {await shell.dispose();}
  });
}
