import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
import cases from "../tests/fixtures/yq-tag-clobber.json" with {type: "json"};

// Reference results captured from Mike yq 4.54.3.
for (const mode of ["eval", "eval-all"]) {
  test(`Rust yq ${mode} supports tag-clobber assignment`, async () => {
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

test("Rust jq rejects yq tag-clobber assignment", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const expression of [". =c false", ".a =c false", ".[0] =c false"]) {
      const result = await shell.exec(`jq -n '${expression}'`);
      assert.notEqual(result.exitCode, 0, expression);
      assert.equal(result.stdout, "");
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
