import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maxSyntaxDepth of [undefined, 1, 100000]) {
  for (const suppliedAt of ["construction", "execution"]) {
    test(`Rust-WASM nested groups with maxSyntaxDepth=${maxSyntaxDepth} at ${suppliedAt}`, async () => {
      const limits = maxSyntaxDepth === undefined ? {} : { maxSyntaxDepth };
      const shell = await createRustWasmBash({
        forceNative: true,
        cwd: "/workspace",
        env: { LC_ALL: "C", PATH: "" },
        ...(suppliedAt === "construction" ? { limits } : {}),
      });
      try {
        const result = await shell.exec("( ( printf ok ) )", {
          signal: AbortSignal.timeout(2000),
          ...(suppliedAt === "execution" ? { limits } : {}),
        });
        if (maxSyntaxDepth === 1) {
          assert.equal(result.exitCode, 2);
          assert.equal(result.stdout, "");
          assert.match(result.stderr, /Syntax nesting exceeds 1/);
        } else {
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "ok", ""]);
        }
        const recovered = await shell.exec("printf recovered");
        assert.deepEqual([recovered.exitCode, recovered.stdout, recovered.stderr], [0, "recovered", ""]);
      } finally { await shell.dispose(); }
    });
  }
}

test("Rust-WASM checks syntax depth before effects and accepts the exact depth", async () => {
  const shell = await createRustWasmBash({ forceNative: true, limits: { maxSyntaxDepth: 2 } });
  try {
    const result = await shell.exec("printf started > /started; ( ( printf ok ) )");
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Syntax nesting exceeds 2/);
    assert.equal((await shell.exec("test -e /started")).exitCode, 1);
    const accepted = await shell.exec("( ( printf ok ) ); ( ( printf ok ) )", { limits: { maxSyntaxDepth: 3 } });
    assert.deepEqual([accepted.exitCode, accepted.stdout, accepted.stderr], [0, "okok", ""]);
    await assert.rejects(shell.exec("printf first; printf second", { limits: { maxCommands: 1 } }), {
      name: "ShellLimitError", limit: "maxCommands",
    });
  } finally { await shell.dispose(); }
});

test("Rust-WASM syntax depth counts commands rather than parentheses in words", async () => {
  const shell = await createRustWasmBash({ forceNative: true, limits: { maxSyntaxDepth: 1 } });
  try {
    const result = await shell.exec("printf '(('; printf '))'");
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "(())", ""]);
    const empty = await shell.exec("", { limits: { maxSyntaxDepth: 0 } });
    assert.equal(empty.exitCode, 0);
    const rejected = await shell.exec("printf forbidden", { limits: { maxSyntaxDepth: 0 } });
    assert.equal(rejected.exitCode, 2);
    assert.equal(rejected.stdout, "");
    assert.match(rejected.stderr, /Syntax nesting exceeds 0/);
  } finally { await shell.dispose(); }
});

test("Rust-WASM rejects deep groups before recursively parsing their bodies", async () => {
  const shell = await createRustWasmBash({ forceNative: true, limits: { maxSyntaxDepth: 1 } });
  try {
    const result = await shell.exec("( ".repeat(1000) + "printf forbidden" + " )".repeat(1000));
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /Syntax nesting exceeds 1/);
    assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
  } finally { await shell.dispose(); }
});

for (const script of [
  "(\n ( printf ok )\n)",
  "{ { printf ok; }; }",
  "if true; then ( printf ok ); fi",
  "for item in once; do ( printf ok ); done",
  "case once in once) ( printf ok );; esac",
  "f() { printf ok; }; f",
  "shopt -s expand_aliases\nalias nested='( ( printf ok ) )'\nnested",
]) {
  test(`Rust-WASM applies syntax depth throughout compound parsing: ${script}`, async () => {
    const shell = await createRustWasmBash({ forceNative: true, limits: { maxSyntaxDepth: 2 } });
    try {
      const rejected = await shell.exec(script);
      assert.equal(rejected.exitCode, 2);
      assert.equal(rejected.stdout, "");
      assert.match(rejected.stderr, /Syntax nesting exceeds 2/);
      const accepted = await shell.exec(script, { limits: { maxSyntaxDepth: 3 } });
      assert.deepEqual([accepted.exitCode, accepted.stdout, accepted.stderr], [0, "ok", ""]);
    } finally { await shell.dispose(); }
  });
}
