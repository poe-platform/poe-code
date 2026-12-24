import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("Rust UnRTF admits inline GNU text while preserving validation and budgets", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  const stdin = String.raw`{\rtf1\ansi Hello world.\par Second paragraph.}`;
  try {
    const result = await shell.exec("unrtf --text --inline --quiet", {stdin});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "Hello world.\nSecond paragraph.", ""]);
    const invalid = await shell.exec("unrtf --text --inline --quiet", {stdin: String.raw`{\rtf1 unterminated`});
    assert.equal(invalid.exitCode, 1);
    assert.equal(invalid.stdout, "");
    assert.match(invalid.stderr, /E_PARSE/);
    await assert.rejects(shell.exec("unrtf --text --inline --quiet", {
      stdin, limits: {maxOutputBytes: 8},
    }), {name: "ShellLimitError", limit: "maxOutputBytes"});
    await assert.rejects(shell.exec("unrtf --text --inline --quiet", {
      stdin: `{\\rtf1 ${"x".repeat(262144)}}`,
      limits: {maxOutputBytes: 1048576, maxMemoryBytes: 65536},
    }), {name: "ShellLimitError", limit: "maxMemoryBytes"});
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
