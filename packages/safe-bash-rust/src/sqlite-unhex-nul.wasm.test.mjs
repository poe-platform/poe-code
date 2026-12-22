import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-sqlite3/src/unhex-nul-cases.json", import.meta.url), "utf8"));

test(`Rust public sqlite UNHEX NUL boundary matches native`, async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const [index, item] of cases.entries()) {
      for (const [input, stdout] of [
        [item.input, item.stdout],
        ["SELECT typeof(value),hex(value) FROM decoded;", item.stdout.split("\n").slice(-2).join("\n")],
      ]) {
        const result = await shell.exec(`sqlite3 /unhex${index}.db`, { stdin: input });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], item.name);
      }
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
