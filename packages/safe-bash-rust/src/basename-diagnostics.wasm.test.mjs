import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const iterations of [1, 2]) {
  test(`Rust basename extra operands retain diagnostics and substitution status (${iterations} iterations)`, {skip: !WebAssembly.Suspending}, async () => {
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    try {
      const command = "x=$(basename foo.txt -s .txt bar.txt)";
      const result = await shell.exec(iterations === 1 ? command : `for i in 1 2; do ${command}; done`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "basename: extra operand '.txt'\nTry 'basename --help' for more information.\n".repeat(iterations));
      assert.equal(shell._companion, null);
    } finally {await shell.dispose();}
  });
}
