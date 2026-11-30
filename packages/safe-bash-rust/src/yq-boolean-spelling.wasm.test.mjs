import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../tests/fixtures/yq-boolean-spelling.json" with {type: "json"};

// Reference results captured from Mike yq 4.54.3.
for (const mode of ["eval", "eval-all"]) {
  test(`Rust yq ${mode} preserves boolean spelling in expressions`, async () => {
    const shell = new RustWasmBash({cwd: "/", forceNative: true});
    try {
      for (const item of cases) {
        const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
        const result = await shell.exec(`yq ${mode} ${args}`, {stdin: item.input});
        assert.deepEqual(
          [result.exitCode, result.stdout, result.stderr],
          [item.exitCode, item.stdout, item.stderr],
          `${item.args.at(-1)} on ${item.input}`,
        );
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}
