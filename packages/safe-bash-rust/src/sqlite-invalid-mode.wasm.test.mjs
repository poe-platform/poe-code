import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test(`Rust sqlite rejects unknown modes without changing output settings`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [setup, expected] of [["", "1|2\n"], [".mode csv\n.headers on\n", "a,b\r\n1,2\r\n"], [".separator :\n", "1:2\n"], [".mode quote\n", "1,2\n"]]) {
      for (const bail of [false, true]) {
        const input = `${setup}${bail ? ".bail on\n" : ""}.mode nonsense\nSELECT 1 AS a, 2 AS b;\n`;
        const result = await shell.exec("sqlite3 :memory:", {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, bail ? "" : expected, "Error: mode should be one of: ascii box column csv html insert json line list markdown quote table tabs tcl\n"]);
      }
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
