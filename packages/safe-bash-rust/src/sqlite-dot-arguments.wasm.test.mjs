import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test(`Rust sqlite boolean dot commands require one argument`, async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const command of [".headers", ".bail"]) for (const prior of ["on", "off"]) for (const argument of ["", "on off", "\"on\"off", "'on' off"]) {
      const input = `${command} ${prior}\n${command} ${argument}\nSELECT 1 AS a;\n`;
      const result = await shell.exec("sqlite3 :memory:", {stdin: input});
      assert.equal(result.exitCode, 1, `${command} ${prior}: ${argument}`);
      assert.equal(result.stderr, `Usage: ${command} on|off\n`);
      assert.equal(result.stdout, prior === "on" ? command === ".bail" ? "" : "a\n1\n" : "1\n");
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
