import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { FuseFileSystem } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createCpCommand } from "./index.js";

async function execute(fs: FuseFileSystem, args: string[]) {
  let stdout = "", stderr = "";
  const result = await createCpCommand().execute({
    command: "cp", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
  });
  return { ...result, stdout, stderr };
}

// Recorded with GNU coreutils cp 9.4, LC_ALL=C. No native commands run in tests.
for (const existing of [false, true]) {
  test(`cp rejects a later source with the same basename (${existing ? "existing" : "new"} destination)`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      for (const directory of ["/a", "/b", "/dest"]) await mkdirFusePath(fs, directory);
      await writeFuseFile(fs, "/a/x", new TextEncoder().encode("first"));
      await writeFuseFile(fs, "/b/x", new TextEncoder().encode("second"));
      await writeFuseFile(fs, "/b/y", new TextEncoder().encode("later"));
      if (existing) await writeFuseFile(fs, "/dest/x", new TextEncoder().encode("old"));
      const result = await execute(fs, ["a/x", "b/x", "b/y", "dest"]);
      assert.deepEqual(result, {
        exitCode: 1, stdout: "", stderr: "cp: will not overwrite just-created 'dest/x' with 'b/x'\n",
      });
      for (const [path, content] of [["/dest/x", "first"], ["/dest/y", "later"], ["/a/x", "first"], ["/b/x", "second"]] as const) {
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, path)), content);
      }
    } finally { await fs.destroy(); }
  });
}

test("cp still overwrites a pre-existing destination with one source", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source", Uint8Array.of(1));
    await writeFuseFile(fs, "/dest", Uint8Array.of(2));
    assert.deepEqual(await execute(fs, ["source", "dest"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/dest"), Uint8Array.of(1));
  } finally { await fs.destroy(); }
});

test("cp still merges recursive sources with the same directory basename", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const directory of ["/a/x", "/b/x", "/dest"]) await mkdirFusePath(fs, directory, { recursive: true });
    await writeFuseFile(fs, "/a/x/child", Uint8Array.of(1));
    await writeFuseFile(fs, "/b/x/child", Uint8Array.of(2));
    assert.deepEqual(await execute(fs, ["-R", "a/x", "b/x", "dest"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/dest/x/child"), Uint8Array.of(2));
  } finally { await fs.destroy(); }
});

test("cp numbered backups retain both sources with the same basename", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const directory of ["/a", "/b", "/dest"]) await mkdirFusePath(fs, directory);
    await writeFuseFile(fs, "/a/x", Uint8Array.of(1));
    await writeFuseFile(fs, "/b/x", Uint8Array.of(2));
    assert.deepEqual(await execute(fs, ["--backup=numbered", "a/x", "b/x", "dest"]), { exitCode: 0, stdout: "", stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/dest/x.~1~"), Uint8Array.of(1));
    assert.deepEqual(await readFuseFile(fs, "/dest/x"), Uint8Array.of(2));
  } finally { await fs.destroy(); }
});
