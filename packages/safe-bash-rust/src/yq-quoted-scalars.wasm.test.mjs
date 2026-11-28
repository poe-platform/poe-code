import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("Rust yq preserves single-quoted string types and apostrophes without a bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [scalar, expected] of [["'true'", "true"], ["'null'", "null"], ["'it''s'", "it's"]]) {
      const result = await shell.exec(`printf "key: ${scalar}\\n" | yq -ojson .`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {key: expected});
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});

test("Rust yq decodes quoted mapping keys without a bridge", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const key of ["a\tb", 'it"s', "a\\b", "λ", "it's"]) {
      const document = `${JSON.stringify(key)}: keep\n`;
      const result = await shell.exec(`printf '%s' '${document.replaceAll("'", "'\\''")}' | yq -ojson .`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {[key]: "keep"});
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
