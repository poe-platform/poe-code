import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 100000]) {
  test(`native env -S shebang work quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxEnvSplitWork: maximum },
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
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum === 0 || maximum === 1
          ? [125, "", `env: split-string work limit exceeded (${maximum})\n`]
          : [0, "hello", ""]);
      }
      const recovery = await shell.exec("env sh /workspace/runner");
      assert.deepEqual([recovery.exitCode, recovery.stdout, recovery.stderr], [0, "hello", ""]);
    } finally { await shell.dispose(); }
  });
}

test("native env split work quota has an inclusive boundary and resets per invocation", async () => {
  const shell = await createRustWasmBash({ forceNative: true, limits: { maxEnvSplitWork: 0 } });
  try {
    for (const maximum of [20, 21, 100000]) {
      const result = await shell.exec("env -S 'printf hi'; env -S 'printf hi'", {
        limits: { maxEnvSplitWork: maximum },
      });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum < 21
        ? [125, "", `env: split-string work limit exceeded (${maximum})\n`.repeat(2)]
        : [0, "hihi", ""]);
    }
    assert.equal((await shell.exec("env -S 'printf hi'")).exitCode, 125);
    const bytes = await shell.exec("env -S 'printf hi'", {
      limits: { maxEnvSplitWork: 100000, maxEnvSplitBytes: 0 },
    });
    assert.deepEqual([bytes.exitCode, bytes.stdout, bytes.stderr],
      [125, "", "env: split-string byte limit exceeded (0)\n"]);
    await assert.rejects(shell.exec("env -S 'printf hello'", {
      limits: { maxEnvSplitWork: 100000, maxOutputBytes: 3 },
    }), /maxOutputBytes/);
  } finally { await shell.dispose(); }
});

test("native env split work rejection prevents script side effects", async () => {
  const shell = await createRustWasmBash({
    forceNative: true,
    cwd: "/workspace",
    limits: { maxEnvSplitWork: 0 },
    files: {
      "/workspace/runner": {
        content: "#!/usr/bin/env -S sh\nprintf changed > /workspace/effect\n",
        mode: 0o755,
      },
    },
  });
  try {
    assert.equal((await shell.exec("/workspace/runner")).exitCode, 125);
    assert.equal((await shell.exec("test -e /workspace/effect")).exitCode, 1);
    assert.equal((await shell.exec("/workspace/runner", { limits: { maxEnvSplitWork: 100000 } })).exitCode, 0);
    assert.equal((await shell.exec("cat /workspace/effect")).stdout, "changed");
  } finally { await shell.dispose(); }
});

test("native env split work quota can exceed the default ceiling", async () => {
  const value = "x".repeat(1048576);
  const shell = await createRustWasmBash({
    forceNative: true,
    limits: { maxEnvSplitBytes: 2097152 },
    env: { VALUE: value },
  });
  try {
    const blocked = await shell.exec("env -S 'printf ${VALUE}'");
    assert.deepEqual([blocked.exitCode, blocked.stdout, blocked.stderr],
      [125, "", "env: split-string work limit exceeded (1048576)\n"]);
    const allowed = await shell.exec("env -S 'printf ${VALUE}'", {
      limits: { maxEnvSplitWork: 2097152 },
    });
    assert.deepEqual([allowed.exitCode, allowed.stdout, allowed.stderr], [0, value, ""]);
  } finally { await shell.dispose(); }
});
