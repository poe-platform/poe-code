import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const unsupportedCpuLimit = {
  name: "TypeError",
  message: "Rust-WASM does not support finite maxCpuMs",
};
const loop = "for ((i=0;i<10000;i++)); do :; done; printf done";

for (const maxCpuMs of [0, 1]) {
  test(`Rust-WASM rejects maxCpuMs=${maxCpuMs} at construction`, async () => {
    await assert.rejects(async () => createRustWasmBash({ forceNative: true, limits: { maxCpuMs } }), unsupportedCpuLimit);
  });

  test(`Rust-WASM rejects maxCpuMs=${maxCpuMs} before script side effects`, async () => {
    const shell = await createRustWasmBash({ forceNative: true });
    try {
      await assert.rejects(shell.exec(`printf started > /started; ${loop}`, {
        limits: { maxCpuMs, maxCommands: 100000, maxLoopIterations: 100000 },
      }), unsupportedCpuLimit);
      assert.equal((await shell.exec("test -e /started")).exitCode, 1);
      assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
    } finally { await shell.dispose(); }
  });
}

test("Rust-WASM rejects finite CPU limits before changing other session limits", async () => {
  const shell = await createRustWasmBash({ forceNative: true });
  try {
    assert.throws(() => shell.setLimits({ maxCommands: 0, maxCpuMs: 1 }), unsupportedCpuLimit);
    assert.equal(shell.execSync("printf unchanged").stdout, "unchanged");
  } finally { await shell.dispose(); }
});

for (const limits of [{}, { maxCpuMs: undefined }, { maxCpuMs: Infinity }]) {
  test(`Rust-WASM allows unrestricted CPU with ${String(limits.maxCpuMs)}`, async () => {
    const shell = await createRustWasmBash({ forceNative: true, limits });
    try {
      const result = await shell.exec(loop, { limits });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "done", ""]);
    } finally { await shell.dispose(); }
  });
}

for (const maxCpuMs of [undefined, Infinity]) {
  for (const key of ["maxCommands", "maxLoopIterations"]) {
    test(`Rust-WASM enforces ${key} independently with maxCpuMs=${String(maxCpuMs)}`, async () => {
      const shell = await createRustWasmBash({ forceNative: true });
      try {
        await assert.rejects(shell.exec(loop, { limits: { maxCpuMs, [key]: 1 } }), {
          name: "ShellLimitError", limit: key,
        });
      } finally { await shell.dispose(); }
    });
  }
}
