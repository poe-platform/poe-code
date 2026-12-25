import assert from "node:assert/strict";
import { test } from "node:test";
import { createRustWasmBash } from "./index.js";

const script = 'shopt -s globstar; printf "%s\\n" **/file';
const fixture = {
  forceNative: true, cwd: "/workspace", env: { LC_ALL: "C", PATH: "" },
  directories: ["/workspace/a/b"],
  files: { "/workspace/a/b/file": { content: "x", mode: 493 } },
};

for (const maximum of [undefined, 0, 2, 3, 100000]) {
  for (const perExec of [false, true]) {
    test(`Rust-WASM globstar entries ${maximum ?? "omitted"} (${perExec ? "exec" : "constructor"})`, async () => {
      const limits = maximum === undefined ? undefined : { maxGlobstarEntries: maximum };
      const shell = await createRustWasmBash({ ...fixture, limits: perExec ? undefined : limits });
      try {
        const result = shell.exec(script, {
          limits: perExec ? limits : undefined, signal: AbortSignal.timeout(2000),
        });
        if (maximum < 3) await assert.rejects(result, /EFBIG/);
        else {
          const { exitCode, stdout, stderr } = await result;
          assert.deepEqual([exitCode, stdout, stderr], [0, "a/b/file\n", ""]);
        }
        assert.equal(shell._companion, null);
        assert.equal((await shell.exec("printf recovered")).stdout, "recovered");
      } finally { await shell.dispose(); }
    });
  }
}

test("Rust-WASM globstar entry accounting is shared across words and commands and resets per exec", async () => {
  const shell = await createRustWasmBash({ ...fixture, limits: { maxGlobstarEntries: 3 } });
  try {
    for (const command of [
      'shopt -s globstar; printf "%s\\n" **/file **/file',
      `${script}; printf "%s\\n" **/file`,
    ]) {
      await assert.rejects(shell.exec(command), /EFBIG/);
      assert.equal((await shell.exec(command, { limits: { maxGlobstarEntries: 6 } })).stdout,
        "a/b/file\na/b/file\n");
    }
    assert.equal((await shell.exec(script)).stdout, "a/b/file\n");
    await assert.rejects(shell.exec(script, { limits: { maxGlobstarEntries: 0 } }), /EFBIG/);
    assert.equal((await shell.exec(script)).stdout, "a/b/file\n");
  } finally { await shell.dispose(); }
});

test("Rust-WASM globstar quota stops effects, counts wildcard prefixes, and preserves independent limits", async () => {
  const shell = await createRustWasmBash(fixture);
  try {
    await assert.rejects(shell.exec(`${script} > /output; touch /late`, {
      limits: { maxGlobstarEntries: 2 },
    }), /EFBIG/);
    assert.equal((await shell.exec("test -e /output")).exitCode, 1);
    assert.equal((await shell.exec("test -e /late")).exitCode, 1);
    await assert.rejects(shell.exec('shopt -s globstar; printf "%s\\n" */**/file', {
      limits: { maxGlobstarEntries: 2 },
    }), /EFBIG/);
    assert.equal((await shell.exec('shopt -s globstar; printf "%s\\n" */**/file', {
      limits: { maxGlobstarEntries: 3 },
    })).stdout, "a/b/file\n");
    for (const command of ['shopt -s globstar; printf "%s\\n" a/*/file', 'shopt -u globstar; printf "%s\\n" **/b/file']) {
      assert.equal((await shell.exec(command, { limits: { maxGlobstarEntries: 0 } })).stdout, "a/b/file\n");
    }
    for (const limits of [{ maxCommands: 0 }, { maxFileSystemOperations: 0 }, { maxExpansionFields: 0 }]) {
      await assert.rejects(shell.exec(script, { limits: { maxGlobstarEntries: 100000, ...limits } }),
        { name: "ShellLimitError", limit: Object.keys(limits)[0] });
    }
    assert.equal((await shell.exec(script)).stdout, "a/b/file\n");
  } finally { await shell.dispose(); }
});

test("Rust-WASM globstar entries count filtered names and allow empty directories at zero", async () => {
  const shell = await createRustWasmBash({
    ...fixture, directories: [...fixture.directories, "/empty"],
    files: { ...fixture.files, "/workspace/.hidden": "x" },
  });
  try {
    await assert.rejects(shell.exec(script, { limits: { maxGlobstarEntries: 3 } }), /EFBIG/);
    assert.equal((await shell.exec(script, { limits: { maxGlobstarEntries: 4 } })).stdout, "a/b/file\n");
    const empty = await shell.exec('cd /empty; shopt -s globstar; printf "%s\\n" **/file', {
      limits: { maxGlobstarEntries: 0 },
    });
    assert.deepEqual([empty.exitCode, empty.stdout, empty.stderr], [0, "**/file\n", ""]);
  } finally { await shell.dispose(); }
});
