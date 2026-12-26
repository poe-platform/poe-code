import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 100000]) {
  test(`native env -S shebang expansion quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxEnvSplitExpansions: maximum },
      env: { LC_ALL: "C", PATH: "", FLAGS: "-e" },
      files: {
        "/workspace/runner": {
          content: "#!/usr/bin/env -S sh ${FLAGS}\nprintf hello\n",
          mode: 0o755,
        },
      },
    });
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await shell.exec("/workspace/runner", { signal: AbortSignal.timeout(2000) });
        assert.equal(shell._companion, null);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum === 0
          ? [125, "", "env: split-string expansion limit exceeded (0)\n"]
          : [0, "hello", ""]);
      }
      const recovery = await shell.exec("env sh /workspace/runner");
      assert.deepEqual([recovery.exitCode, recovery.stdout, recovery.stderr], [0, "hello", ""]);
    } finally { await shell.dispose(); }
  });
}

test("native env split expansions count each -S and isolate execution limits", async () => {
  const shell = await createRustWasmBash({ forceNative: true, limits: { maxEnvSplitExpansions: 0 } });
  try {
    // Each split produces the next -S option, then finally the command.
    for (const count of [1, 2, 33]) {
      const command = `env ${"-S ".repeat(count)}'printf hello'`;
      for (const maximum of [count - 1, count, 100000]) {
        const result = await shell.exec(command, { limits: { maxEnvSplitExpansions: maximum } });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum < count
          ? [125, "", `env: split-string expansion limit exceeded (${maximum})\n`]
          : [0, "hello", ""]);
      }
    }
    const blocked = await shell.exec("env -S 'printf hello'");
    assert.deepEqual([blocked.exitCode, blocked.stdout, blocked.stderr],
      [125, "", "env: split-string expansion limit exceeded (0)\n"]);
    const bytesBlocked = await shell.exec("env -S 'printf hello'", {
      limits: { maxEnvSplitExpansions: 100000, maxEnvSplitBytes: 0 },
    });
    assert.deepEqual([bytesBlocked.exitCode, bytesBlocked.stdout, bytesBlocked.stderr],
      [125, "", "env: split-string byte limit exceeded (0)\n"]);
    const separateInvocations = await shell.exec("env -S 'printf hello'; env -S 'printf hello'", {
      limits: { maxEnvSplitExpansions: 1 },
    });
    assert.deepEqual([separateInvocations.exitCode, separateInvocations.stdout, separateInvocations.stderr],
      [0, "hellohello", ""]);
  } finally { await shell.dispose(); }
});

test("native env split expansions retain the default ceiling", async () => {
  const shell = await createRustWasmBash({ forceNative: true });
  try {
    for (const count of [32, 33]) {
      const result = await shell.exec(`env ${"-S ".repeat(count)}'printf hello'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], count > 32
        ? [125, "", "env: split-string expansion limit exceeded (32)\n"]
        : [0, "hello", ""]);
    }
  } finally { await shell.dispose(); }
});
