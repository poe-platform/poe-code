import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { FsError, type CommandContext, type FuseFileSystem } from "safe-bash-contracts";
import { createPathchkCommand } from "./index.js";

async function run(args: string[], fs: FuseFileSystem) {
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "pathchk", args, cwd: "/", env: {}, fs,
    stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) { output.stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { output.stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  };
  return { ...await createPathchkCommand().execute(context), ...output };
}

// GNU coreutils 9.7 pathchk.c validate_file_name: lstat failures other than
// ENOENT fail; -p skips filesystem checks. Diagnostics use the C locale.
for (const [code, message] of [
  ["EACCES", "Permission denied"],
  ["ELOOP", "Too many levels of symbolic links"],
  ["EIO", "Input/output error"],
  ["EPERM", "Operation not permitted"],
  ["ENOENT", ""],
] as const) {
  for (const path of ["broken/child", "broken"]) {
    test(`pathchk handles ${code} at ${path}`, async () => {
      const fs = createMemoryFuseFileSystem();
      const failing = { ...fs,
        async lookup(): Promise<never> { throw new FsError(code); },
        async statChild(): Promise<never> { throw new FsError(code); },
      };
      try {
        assert.deepEqual(await run([path], failing), {
          exitCode: message ? 1 : 0, stdout: "",
          stderr: message ? `pathchk: '${path}': ${message}\n` : "",
        });
      } finally { await fs.destroy(); }
    });
  }
}

test("pathchk checks later operands after an error and accepts a final file", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/file", new TextEncoder().encode("unchanged"));
  try {
    assert.deepEqual(await run(["file/child", "file", "file/"], fs), {
      exitCode: 1, stdout: "",
      stderr: "pathchk: 'file/child': Not a directory\npathchk: 'file/': Not a directory\n",
    });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/file")), "unchanged");
  } finally { await fs.destroy(); }
});

test("pathchk leaves final symlinks unresolved but follows directory symlinks", async () => {
  const fs = createMemoryFuseFileSystem();
  await symlinkFusePath(fs, "loop", "/loop");
  await symlinkFusePath(fs, "missing", "/dangling");
  try {
    for (const path of ["loop", "dangling", "dangling/child", "dangling/"]) {
      assert.deepEqual(await run([path], fs), { exitCode: 0, stdout: "", stderr: "" });
    }
    for (const path of ["loop/child", "loop/"]) {
      assert.deepEqual(await run([path], fs), {
        exitCode: 1, stdout: "", stderr: `pathchk: '${path}': Too many levels of symbolic links\n`,
      });
    }
  } finally { await fs.destroy(); }
});

test("pathchk checks root metadata and retains filesystem path limits", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    assert.deepEqual(await run(["/"], { ...fs, async getattr(): Promise<never> { throw new FsError("EIO"); } }), {
      exitCode: 1, stdout: "", stderr: "pathchk: '/': Input/output error\n",
    });
    assert.deepEqual(await run(["/./././"], { ...fs, pathLimits: { maxPathComponents: 2 } }), {
      exitCode: 1, stdout: "", stderr: "pathchk: '/./././': File name too long\n",
    });
  } finally { await fs.destroy(); }
});

test("pathchk portability skips lookups and unexpected provider errors propagate", async () => {
  const fs = createMemoryFuseFileSystem();
  const reason = new Error("provider failed");
  const failing = { ...fs,
    async lookup(): Promise<never> { throw reason; },
    async statChild(): Promise<never> { throw reason; },
  };
  try {
    assert.deepEqual(await run(["-p", "broken/child"], failing), { exitCode: 0, stdout: "", stderr: "" });
    await assert.rejects(run(["broken/child"], failing), error => error === reason);
  } finally { await fs.destroy(); }
});
