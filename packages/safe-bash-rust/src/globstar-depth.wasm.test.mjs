import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const script = 'shopt -s globstar; printf "%s\\n" **/file';
const exceeded = { name: "ShellLimitError", limit: "maxGlobstarDepth" };
const options = {
  forceNative: true,
  cwd: "/workspace",
  env: { LC_ALL: "C", PATH: "" },
  directories: ["/workspace/a/b"],
  files: { "/workspace/a/b/file": { content: "x", mode: 493 } },
};

for (const maxGlobstarDepth of [undefined, 0, 1, 2, 100000]) {
  for (const perExec of [false, true]) {
    test(`Rust-WASM globstar depth ${maxGlobstarDepth ?? "omitted"} (${perExec ? "exec" : "constructor"})`, async () => {
      const limits = { maxGlobstarDepth };
      const shell = await createRustWasmBash({ ...options, limits: perExec ? undefined : limits });
      try {
        const result = shell.exec(script, {
          limits: perExec ? limits : undefined, signal: AbortSignal.timeout(2000),
        });
        if (maxGlobstarDepth < 2) await assert.rejects(result, exceeded);
        else {
          const { exitCode, stdout, stderr } = await result;
          assert.deepEqual({ exitCode, stdout, stderr }, { exitCode: 0, stdout: "a/b/file\n", stderr: "" });
        }
        assert.equal(shell._companion, null);
        assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
      } finally { await shell.dispose(); }
    });
  }
}

test("Rust-WASM globstar depth rejects before command effects and restores per-exec limits", async () => {
  const shell = await createRustWasmBash({ ...options, limits: { maxGlobstarDepth: 0 } });
  try {
    await assert.rejects(shell.exec(`${script} > /consumed`), exceeded);
    assert.equal((await shell.exec("test -e /consumed")).exitCode, 1);
    assert.equal((await shell.exec(script, { limits: { maxGlobstarDepth: 2 } })).stdout, "a/b/file\n");
    await assert.rejects(shell.exec(script), exceeded);
    for (const limits of [{ maxExpansionFields: 0 }, { maxExpansionBytes: 0 }, { maxCommands: 0 }]) {
      await assert.rejects(shell.exec(script, { limits: { maxGlobstarDepth: 100000, ...limits } }), {
        name: "ShellLimitError", limit: Object.keys(limits)[0],
      });
    }
  } finally { await shell.dispose(); }
});

test("Rust-WASM globstar depth counts only directories consumed by globstars", async () => {
  const shell = await createRustWasmBash(options);
  try {
    for (const pattern of ["**/file", "**", "**/", "**/**/file", "**/b/**/file"]) {
      await assert.rejects(shell.exec(`shopt -s globstar; printf '%s\\n' ${pattern}`, {
        limits: { maxGlobstarDepth: 1 },
      }), exceeded);
      assert.equal((await shell.exec(`shopt -s globstar; printf '%s\\n' ${pattern}`, { limits: { maxGlobstarDepth: 2 } })).exitCode, 0);
    }
    assert.equal((await shell.exec("shopt -s globstar; printf '%s\\n' a/b/**", { limits: { maxGlobstarDepth: 0 } })).stdout, "a/b/\na/b/file\n");
    for (const pattern of ["a/*/file", "a/*/**/file", "a/b/**/file"]) {
      assert.equal((await shell.exec(`shopt -s globstar; printf '%s\\n' ${pattern}`, { limits: { maxGlobstarDepth: 0 } })).stdout, "a/b/file\n");
    }
    assert.equal((await shell.exec("shopt -u globstar; printf '%s\\n' **/b/file", {
      limits: { maxGlobstarDepth: 0 },
    })).stdout, "a/b/file\n");
  } finally { await shell.dispose(); }
});
