import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const script = 'shopt -s globstar; printf "%s\\n" **/file';
const options = {
  forceNative: true,
  cwd: "/workspace",
  env: { LC_ALL: "C", PATH: "" },
  directories: ["/workspace/a/b"],
  files: { "/workspace/a/b/file": { content: "x", mode: 493 } },
};

for (const maximum of [undefined, 0, 100000]) {
  for (const suppliedAt of ["construction", "execution"]) {
    test(`Rust-WASM globstar states: ${maximum ?? "omitted"} at ${suppliedAt}`, async () => {
      const limits = maximum === undefined ? {} : { maxGlobstarStates: maximum };
      const shell = await createRustWasmBash({
        ...options, ...(suppliedAt === "construction" ? { limits } : {}),
      });
      try {
        const execution = shell.exec(script, {
          signal: AbortSignal.timeout(2000),
          ...(suppliedAt === "execution" ? { limits } : {}),
        });
        if (maximum === 0) {
          await assert.rejects(execution, { name: "ShellLimitError", limit: "maxGlobstarStates" });
        } else {
          const result = await execution;
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a/b/file\n", ""]);
        }
        assert.equal(shell._companion, null);
        assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
      } finally { await shell.dispose(); }
    });
  }
}

test("Rust-WASM globstar states accumulate within exec and reset after failure", async () => {
  const shell = await createRustWasmBash({ ...options, limits: { maxGlobstarStates: 32 } });
  try {
    for (let i = 0; i < 10; i++) {
      assert.equal((await shell.exec(script)).stdout, "a/b/file\n");
    }
    await assert.rejects(shell.exec('shopt -s globstar; printf "%s\\n" ' + "**/file ".repeat(10)),
      { name: "ShellLimitError", limit: "maxGlobstarStates" });
    await assert.rejects(shell.exec('shopt -s globstar; ' + '(printf "%s\\n" **/file); '.repeat(10)),
      { name: "ShellLimitError", limit: "maxGlobstarStates" });
    assert.equal((await shell.exec(script)).stdout, "a/b/file\n");
    await assert.rejects(shell.exec("shopt -s globstar; touch **/file /effect", {
      limits: { maxGlobstarStates: 0 },
    }), { name: "ShellLimitError", limit: "maxGlobstarStates" });
    assert.equal((await shell.exec("test -e /effect")).exitCode, 1);
    assert.equal((await shell.exec(script)).stdout, "a/b/file\n");
  } finally { await shell.dispose(); }
});

test("Rust-WASM globstar states leave ordinary globs and independent limits intact", async () => {
  const shell = await createRustWasmBash({ ...options, limits: { maxGlobstarStates: 0 } });
  try {
    for (const command of [
      'shopt -s globstar; printf "%s\\n" a/b/*',
      'shopt -u globstar; printf "%s\\n" */*/file',
      'shopt -s globstar; printf "%s\\n" "**/file"',
    ]) {
      assert.equal((await shell.exec(command)).exitCode, 0);
    }
    for (const key of ["maxCommands", "maxFileSystemOperations", "maxExpansionBytes"]) {
      await assert.rejects(shell.exec(script, { limits: { maxGlobstarStates: 100000, [key]: 0 } }),
        { name: "ShellLimitError", limit: key });
    }
    assert.equal((await shell.exec(script, { limits: { maxGlobstarStates: 100000 } })).stdout, "a/b/file\n");
    await assert.rejects(shell.exec(script), { name: "ShellLimitError", limit: "maxGlobstarStates" });
  } finally { await shell.dispose(); }
});

test("Rust-WASM bounds traversal states even when a recursive glob has no matches", async () => {
  const shell = await createRustWasmBash({
    ...options,
    directories: Array.from({ length: 40 }, (_, i) => `/workspace/branch${i}/deep`),
    limits: { maxGlobstarStates: 32 },
  });
  try {
    for (const pattern of ["**/missing", "**", "*/**", "**/*", "**/**/file"]) {
      await assert.rejects(shell.exec(`shopt -s globstar; printf '%s\\n' ${pattern}`),
        { name: "ShellLimitError", limit: "maxGlobstarStates" });
      const allowed = await shell.exec(`shopt -s globstar; printf '%s\\n' ${pattern}`, {
        limits: { maxGlobstarStates: 100000 },
      });
      assert.equal(allowed.exitCode, 0);
      assert.equal(allowed.stderr, "");
      if (pattern === "**/missing") assert.equal(allowed.stdout, "**/missing\n");
    }
  } finally { await shell.dispose(); }
});
