import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { RustWasmBash } from "./index.js";

const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/xan-select-output.json", import.meta.url), "utf8"));

for (const fixture of cases) {
  test(`Rust-WASM xan select: ${fixture.name}`, { skip: !WebAssembly.Suspending }, async () => {
    const shell = new RustWasmBash({ cwd: "/", forceNative: true });
    try {
      const result = await shell.exec(`xan select ${fixture.args}`, { stdin: fixture.input });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      if (fixture.file) {
        assert.equal(result.stdout, "");
        assert.equal((await shell.exec(`cat ${fixture.file}`)).stdout, fixture.output);
      } else {
        assert.equal(result.stdout, fixture.output);
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

test("Rust-WASM xan select checks row budgets before publishing", { skip: !WebAssembly.Suspending }, async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    await shell.exec("printf KEEP > selected.csv");
    await assert.rejects(shell.exec("xan select name -o selected.csv", {
      stdin: "name\na\nb\nc\nd\n",
      limits: { maxLoopIterations: 3 },
    }), { name: "ShellLimitError", limit: "maxLoopIterations" });
    assert.equal((await shell.exec("cat selected.csv")).stdout, "KEEP");
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

test("Rust-WASM xan select preserves validation and output errors", { skip: !WebAssembly.Suspending }, async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    const partial = await shell.exec("xan select name -o selected.csv", { stdin: "id,name\n1,Ada\n2\n" });
    assert.equal(partial.exitCode, 1);
    assert.equal(partial.stdout, "");
    assert.equal(partial.stderr, "xan select: CSV error: record 3 (byte: 14): found record with 1 fields, but the previous record has 2 fields\n");
    assert.equal((await shell.exec("cat selected.csv")).stdout, "name\nAda\n");

    const missing = await shell.exec("xan select absent -o selected.csv", { stdin: "id,name\n1,Ada\n" });
    assert.equal(missing.exitCode, 1);
    assert.equal(missing.stdout, "");
    assert.equal(missing.stderr, "xan select: 'absent' does not exist as a named header in the given CSV data.\n");
    assert.equal((await shell.exec("cat selected.csv")).stdout, "name\nAda\n");

    const write = await shell.exec("xan select name -o missing/selected.csv", { stdin: "id,name\n1,Ada\n" });
    assert.equal(write.exitCode, 1);
    assert.equal(write.stdout, "");
    assert.match(write.stderr, /xan: cannot write output file 'missing\/selected.csv': .*ENOENT/);
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
