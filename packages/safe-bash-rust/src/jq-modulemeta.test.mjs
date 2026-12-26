import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

test("Rust jq modulemeta matches the recorded native result for an importable flat module", async () => {
  const bash = createRustWasmBash({
    forceNative: true,
    files: { "/tests/modules/shadow2.jq": "def e: 3;" },
  });
  try {
    // Recorded jq 1.8.2 results; no native reference executable or JS handlers.
    for (const [filter, stdout] of [
      ["modulemeta", '{"deps":[],"defs":["e/0"]}\n'],
      ['import "shadow2" as s; s::e', "3\n"],
    ]) {
      const result = await bash.exec(`jq -L /tests/modules -c '${filter}'`, { stdin: '"shadow2"' });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
  } finally {
    await bash.dispose();
  }
});

test("Rust jq imports exported definitions after a module metadata declaration", async () => {
  const bash = createRustWasmBash({
    forceNative: true,
    files: {
      "/tests/modules/a.jq": 'module {version:1.7};\ndef a: "a";\n',
      "/tests/modules/flat.jq": 'def a: "a";',
    },
  });
  try {
    // Recorded jq 1.8.2 result for the module-header probe and flat imports.
    for (const name of ["a", "flat"]) {
      const result = await bash.exec(`jq -L /tests/modules -c 'import "${name}" as m; m::a'`, { stdin: "null" });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '"a"\n', ""]);
    }
  } finally {
    await bash.dispose();
  }
});

test("Rust jq module declarations preserve filesystem and source limits", async () => {
  const bash = createRustWasmBash({
    forceNative: true,
    files: { "/tests/modules/large.jq": `module {version:1.7}; def e: 3; #${"x".repeat(256)}` },
  });
  try {
    for (const filter of ['"large" | modulemeta', 'import "large" as m; m::e']) {
      const command = `jq -L /tests/modules -nc '${filter}'`;
      await assert.rejects(bash.exec(command, { limits: { maxFileSystemOperations: 0 } }), /maxFileSystemOperations/);
      const result = await bash.exec(command, { limits: { maxSourceBytes: 128 } });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [5, "", "jq: maxSourceBytes limit exceeded\n"]);
    }
  } finally {
    await bash.dispose();
  }
});
