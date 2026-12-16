import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, FsError, shellValueFromBytes, type CommandContext, type FuseFileSystem, type ShellValue } from "safe-bash-contracts";
import { createPathchkCommand } from "./index.js";

async function run(values: ShellValue[], fs: FuseFileSystem, cwd = "/") {
  const argumentValues = createCommandArguments(values);
  const output = { stdout: "", stderr: "" };
  const context: CommandContext = {
    command: "pathchk", args: argumentValues.args, argumentValues, cwd, env: {}, fs,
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

// A raw 0xff entry and its UTF-8 replacement-character spelling are distinct
// filesystem names. A file ancestor fails with ENOTDIR; a directory succeeds.
for (const rawIsFile of [true, false]) {
  test(`pathchk preserves byte identity for a raw ${rawIsFile ? "file" : "directory"} ancestor`, async () => {
    const memory = createMemoryFuseFileSystem();
    const encoder = new TextEncoder();
    // The pinned memory provider accepts UTF-8 names; adapt its lookup boundary
    // to model a byte-capable provider without touching the host filesystem.
    const key = (name: Uint8Array) => name.length === 1 && name[0] === 255 ? encoder.encode("raw") : name;
    const fs: FuseFileSystem = { ...memory,
      lookup: (parent, name, options) => memory.lookup(parent, key(name), options),
    };
    const rawPath = "/work/raw";
    const textPath = "/work/\ufffd";
    const file = rawIsFile ? rawPath : textPath;
    const directory = rawIsFile ? textPath : rawPath;
    const contents = encoder.encode("unchanged");
    try {
      await mkdirFusePath(fs, "/work");
      await writeFuseFile(fs, file, contents);
      await mkdirFusePath(fs, directory);
      for (const prefix of ["", "/work/"]) {
        const operand = shellValueFromBytes(new Uint8Array([
          ...encoder.encode(prefix), 255, ...encoder.encode("/child"),
        ]));
        assert.deepEqual(await run([operand], fs, "/work"), {
          exitCode: rawIsFile ? 1 : 0, stdout: "",
          stderr: rawIsFile ? `pathchk: '${prefix}'$'\\357\\277\\275''/child': Not a directory\n` : "",
        });
        assert.deepEqual(await run([`${prefix}\ufffd/child`], fs, "/work"), {
          exitCode: rawIsFile ? 0 : 1, stdout: "",
          stderr: rawIsFile ? "" : `pathchk: '${prefix}'$'\\357\\277\\275''/child': Not a directory\n`,
        });
      }
      assert.deepEqual(await readFuseFile(fs, file), contents);
    } finally { await fs.destroy(); }
  });
}
