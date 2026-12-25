import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const script = 'printf "abcd\\n" | { read -r value; printf "%s" "$value"; }';
const exceeded = { name: "ShellLimitError", limit: "maxPipelineBytes" };

for (const maxPipelineBytes of [undefined, 3, 5, 100000]) {
  for (const perExec of [false, true]) {
    test(`Rust-WASM pipeline bytes ${maxPipelineBytes} (${perExec ? "exec" : "constructor"})`, async () => {
      const limits = { maxPipelineBytes };
      const shell = await createRustWasmBash({
        forceNative: true, cwd: "/workspace", env: { LC_ALL: "C", PATH: "" },
        limits: perExec ? undefined : limits,
      });
      try {
        const result = shell.exec(script, { limits: perExec ? limits : undefined, signal: AbortSignal.timeout(2000) });
        if (maxPipelineBytes === 3) await assert.rejects(result, exceeded);
        else {
          const { exitCode, stdout, stderr } = await result;
          assert.deepEqual({ exitCode, stdout, stderr }, { exitCode: 0, stdout: "abcd", stderr: "" });
        }
        assert.equal(shell._companion, null);
        assert.equal((await shell.exec('printf recovered')).stdout, "recovered");
      } finally { await shell.dispose(); }
    });
  }
}

for (const lastpipe of [false, true]) {
  test(`Rust-WASM rejects pipeline bytes before downstream effects (lastpipe=${lastpipe})`, async () => {
    const shell = await createRustWasmBash({ forceNative: true });
    try {
      await assert.rejects(shell.exec(`${lastpipe ? "shopt -s lastpipe; " : ""}printf 'abcd\\n' | { read -r value; printf '%s' "$value" > /consumed; }`, {
        limits: { maxPipelineBytes: 3 },
      }), exceeded);
      assert.equal((await shell.exec("test -e /consumed")).exitCode, 1);
      assert.equal((await shell.exec(script, { limits: { maxPipelineBytes: 5 } })).stdout, "abcd");
    } finally { await shell.dispose(); }
  });
}

for (const command of [
  "printf abc | cat | cat",
  "printf abc | cat; printf abc | cat",
  "printf abc | { cat | cat; }",
]) {
  test(`Rust-WASM shares pipeline byte accounting: ${command}`, async () => {
    const shell = await createRustWasmBash({ forceNative: true });
    try {
      await assert.rejects(shell.exec(command, { limits: { maxPipelineBytes: 5 } }), exceeded);
      assert.equal((await shell.exec(command, { limits: { maxPipelineBytes: 6 } })).exitCode, 0);
    } finally { await shell.dispose(); }
  });
}

for (const [command, bytes] of [
  ["printf é | cat", 2],
  ["printf '\\377' | cat", 1],
  ["{ printf abc >&2; } |& cat", 3],
  ["yes | head -c 1", 8192],
  ["yes | cat | head -c 1", 16384],
]) {
  test(`Rust-WASM counts transmitted bytes: ${command}`, async () => {
    const shell = await createRustWasmBash({ forceNative: true });
    try {
      await assert.rejects(shell.exec(command, { limits: { maxPipelineBytes: bytes - 1 } }), exceeded);
      assert.equal((await shell.exec(command, { limits: { maxPipelineBytes: bytes } })).exitCode, 0);
    } finally { await shell.dispose(); }
  });
}

test("Rust-WASM pipeline limits are independent of ordinary output and other limits", async () => {
  const shell = await createRustWasmBash({ forceNative: true });
  try {
    for (const command of ["printf abc", "printf abc > /file | cat", "printf abc >&2 | cat", "printf '' | cat"]) {
      assert.equal((await shell.exec(command, { limits: { maxPipelineBytes: 0 } })).exitCode, 0);
    }
    for (const limits of [{ maxOutputBytes: 1 }, { maxCommands: 0 }, { maxPipelineStages: 1 }]) {
      await assert.rejects(shell.exec(script, { limits: { maxPipelineBytes: 100000, ...limits } }), {
        name: "ShellLimitError", limit: Object.keys(limits)[0],
      });
    }
    assert.equal((await shell.exec(script)).stdout, "abcd");
  } finally { await shell.dispose(); }
});
