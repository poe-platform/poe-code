import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 15, 16, 100000]) {
  test(`native env -S shebang byte quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxEnvSplitBytes: maximum },
      env: { LC_ALL: "C", PATH: "", FLAGS: "-e" },
      files: {
        "/workspace/runner": {
          content: "#!/usr/bin/env -S sh ${FLAGS}\nprintf hello\n",
          mode: 0o755,
        },
      },
    });
    try {
      // The raw split string uses 12 bytes, and its expanded arguments use 4.
      const blocked = maximum !== undefined && maximum < 16;
      for (let attempt = 0; attempt < 2; attempt++) {
        const result = await shell.exec("/workspace/runner", { signal: AbortSignal.timeout(2000) });
        assert.equal(shell._companion, null);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], blocked
          ? [125, "", `env: split-string byte limit exceeded (${maximum})\n`]
          : [0, "hello", ""]);
      }
      const recovery = await shell.exec("env sh /workspace/runner");
      assert.deepEqual([recovery.exitCode, recovery.stdout, recovery.stderr], [0, "hello", ""]);
    } finally { await shell.dispose(); }
  });
}

test("native env split byte quota counts UTF-8 and isolates execution limits", async () => {
  const shell = await createRustWasmBash({
    forceNative: true,
    limits: { maxEnvSplitBytes: 0 },
    env: { VALUE: "éé" },
  });
  try {
    for (const split of ["printf éé", "printf ${VALUE}"]) {
      const bytes = new TextEncoder().encode(split + "printféé").length;
      for (const maximum of [bytes - 1, bytes, 100000]) {
        const result = await shell.exec(`env -S '${split}'`, { limits: { maxEnvSplitBytes: maximum } });
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum < bytes
          ? [125, "", `env: split-string byte limit exceeded (${maximum})\n`]
          : [0, "éé", ""]);
      }
    }
    assert.equal((await shell.exec("env -S 'printf hello'")).exitCode, 125);
    await assert.rejects(shell.exec("env -S 'printf hello'", {
      limits: { maxEnvSplitBytes: 100000, maxOutputBytes: 3 },
    }), /maxOutputBytes/);
  } finally { await shell.dispose(); }
});

test("native env split byte quota can exceed the default ceiling", async () => {
  const value = "x".repeat(131072);
  const shell = await createRustWasmBash({ forceNative: true, env: { VALUE: value } });
  try {
    const blocked = await shell.exec("env -S 'printf ${VALUE}'");
    assert.deepEqual([blocked.exitCode, blocked.stdout, blocked.stderr],
      [125, "", "env: split-string byte limit exceeded (131072)\n"]);
    const allowed = await shell.exec("env -S 'printf ${VALUE}'", {
      limits: { maxEnvSplitBytes: 262144 },
    });
    assert.deepEqual([allowed.exitCode, allowed.stdout, allowed.stderr], [0, value, ""]);
  } finally { await shell.dispose(); }
});
