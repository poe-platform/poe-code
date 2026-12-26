import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 2, 100000]) {
  test(`native env -S shebang argument quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxEnvSplitArguments: maximum },
      env: { LC_ALL: "C", PATH: "", FLAGS: "-e" },
      files: {
        "/workspace/runner": {
          content: "#!/usr/bin/env -S sh ${FLAGS}\nprintf hello\n",
          mode: 0o755,
        },
      },
    });
    try {
      const blocked = maximum !== undefined && maximum < 2;
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await shell.exec("/workspace/runner", { signal: AbortSignal.timeout(2000) });
        assert.equal(shell._companion, null);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], blocked
          ? [125, "", `env: split-string argument limit exceeded (${maximum})\n`]
          : [0, "hello", ""]);
      }
      const recovery = await shell.exec("env sh /workspace/runner");
      assert.deepEqual([recovery.exitCode, recovery.stdout, recovery.stderr], [0, "hello", ""]);
    } finally { await shell.dispose(); }
  });
}

test("native env split argument quota isolates executions and other limits", async () => {
  const shell = await createRustWasmBash({ forceNative: true, limits: { maxEnvSplitArguments: 0 } });
  try {
    for (const maximum of [1, 2, 100000]) {
      const result = await shell.exec("env -S 'printf hello'", { limits: { maxEnvSplitArguments: maximum } });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum < 2
        ? [125, "", `env: split-string argument limit exceeded (${maximum})\n`]
        : [0, "hello", ""]);
    }
    assert.equal((await shell.exec("env -S 'printf hello'")).exitCode, 125);
    const byteLimited = await shell.exec("env -S 'printf hello'", {
      limits: { maxEnvSplitArguments: 100000, maxEnvSplitBytes: 0 },
    });
    assert.deepEqual([byteLimited.exitCode, byteLimited.stdout, byteLimited.stderr],
      [125, "", "env: split-string byte limit exceeded (0)\n"]);
    await assert.rejects(shell.exec("env -S 'printf hello'", {
      limits: { maxEnvSplitArguments: 100000, maxOutputBytes: 3 },
    }), /maxOutputBytes/);
  } finally { await shell.dispose(); }
});

test("native env split argument quota can exceed the default ceiling", async () => {
  const command = `env -S 'printf %s ${"x ".repeat(10000)}'`;
  const shell = await createRustWasmBash({ forceNative: true });
  try {
    const blocked = await shell.exec(command);
    assert.deepEqual([blocked.exitCode, blocked.stdout, blocked.stderr],
      [125, "", "env: split-string argument limit exceeded (10000)\n"]);
    const allowed = await shell.exec(command, { limits: { maxEnvSplitArguments: 100000 } });
    assert.deepEqual([allowed.exitCode, allowed.stdout, allowed.stderr], [0, "x".repeat(10000), ""]);
  } finally { await shell.dispose(); }
});
