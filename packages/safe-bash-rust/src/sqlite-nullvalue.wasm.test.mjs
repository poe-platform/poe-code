import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test(`Rust sqlite3 validates and decodes nullvalue arguments`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [argument, expected] of [
      [String.raw`"a\tb"`, "a\tb\n"],
      [String.raw`"a\"b"`, 'a"b\n'],
      [String.raw`"a\""`, 'a"\n'],
      [String.raw`'a\tb'`, "a\\tb\n"],
      ['""', "\n"],
      [String.raw`"\xC3\xA9"`, "é\n"],
      [String.raw`"a\0tail"`, "a\n"],
    ]) {
      const result = await shell.exec(`sqlite3 :memory: <<'SQL'\n.nullvalue ${argument}\nSELECT NULL;\nSQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], argument);
    }
    for (const argument of ["", "one two"]) for (const bail of [false, true]) {
      const result = await shell.exec(`sqlite3 ${bail ? "-bail " : ""}:memory: <<'SQL'\n.nullvalue before\n.nullvalue ${argument}\nSELECT NULL;\nSQL`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, bail ? "" : "before\n", "Usage: .nullvalue STRING\n"]);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
