import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

for (const maximum of [undefined, 0, 1, 10, 11, 100000]) {
  test(`native dirs output quota: ${maximum ?? "omitted"}`, async () => {
    const shell = await createRustWasmBash({
      forceNative: true,
      cwd: "/workspace",
      limits: maximum === undefined ? undefined : { maxDirectoryStackOutputBytes: maximum },
      env: { LC_ALL: "C", PATH: "" },
    });
    try {
      const result = await shell.exec("dirs", { signal: AbortSignal.timeout(2000) });
      assert.equal(shell._companion, null);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], maximum < 11
        ? [1, "", "dirs: display byte limit exceeded\n"]
        : [0, "/workspace\n", ""]);
      assert.equal((await shell.exec("pwd")).stdout, "/workspace\n");
    } finally { await shell.dispose(); }
  });
}

test("native directory stack output counts formatted UTF-8 bytes, separators, and newlines", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/home/é", env: { LC_ALL: "C", PATH: "", HOME: "/home" },
  });
  try {
    for (const [command, expected] of [
      ["dirs", "~/é /other\n"],
      ["dirs -l", "/home/é /other\n"],
      ["dirs -p", "~/é\n/other\n"],
      ["dirs -v", " 0  ~/é\n 1  /other\n"],
      ["dirs +0", "~/é\n"],
      ["dirs +1", "/other\n"],
    ]) {
      const bytes = Buffer.byteLength(expected);
      const script = `pushd -n /other >/dev/null 2>/dev/null; ${command}`;
      const exact = await shell.exec(script, { limits: { maxDirectoryStackOutputBytes: bytes } });
      assert.deepEqual([exact.exitCode, exact.stdout, exact.stderr], [0, expected, ""], command);
      const short = await shell.exec(script, { limits: { maxDirectoryStackOutputBytes: bytes - 1 } });
      assert.deepEqual([short.exitCode, short.stdout, short.stderr],
        [1, "", "dirs: display byte limit exceeded\n"], command);
    }
    const clear = await shell.exec("dirs -c", { limits: { maxDirectoryStackOutputBytes: 0 } });
    assert.deepEqual([clear.exitCode, clear.stdout, clear.stderr], [0, "", ""]);
    assert.equal((await shell.exec("dirs")).stdout, "~/é\n");
  } finally { await shell.dispose(); }
});

test("native directory stack output quotas are per display and independent of other limits", async () => {
  const shell = await createRustWasmBash({
    forceNative: true, cwd: "/workspace", limits: { maxDirectoryStackOutputBytes: 1 },
    env: { LC_ALL: "C", PATH: "" }, directories: ["/other"],
  });
  try {
    const allowed = await shell.exec("dirs; dirs", { limits: { maxDirectoryStackOutputBytes: 11 } });
    assert.deepEqual([allowed.exitCode, allowed.stdout, allowed.stderr], [0, "/workspace\n/workspace\n", ""]);
    assert.equal((await shell.exec("dirs")).exitCode, 1);
    await assert.rejects(shell.exec("dirs", { limits: { maxDirectoryStackOutputBytes: 100000, maxOutputBytes: 1 } }),
      { name: "ShellLimitError", limit: "maxOutputBytes" });
    await assert.rejects(shell.exec("dirs", { limits: { maxDirectoryStackOutputBytes: 100000, maxCommands: 0 } }),
      { name: "ShellLimitError", limit: "maxCommands" });
    for (const command of ["pushd /other", "pushd -n /other", "pushd +1", "pushd", "popd", "popd -n"]) {
      const result = await shell.exec(`pushd -n /other >/dev/null 2>/dev/null; ${command}`);
      assert.equal(result.exitCode, 1, command);
      assert.equal(result.stdout, "", command);
      assert.match(result.stderr, /display byte limit exceeded/, command);
    }
    assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
  } finally { await shell.dispose(); }
});
