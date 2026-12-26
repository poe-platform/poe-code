import assert from "node:assert/strict";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, readlinkFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource, type FuseFileSystem } from "safe-bash-contracts";
import reference from "./fixtures/incremental-type-reference.json" with { type: "json" };
import { createTarCommand } from "./index.js";

async function restore(fs: FuseFileSystem, archive: string, flags: string[]) {
  await writeFuseFile(fs, "/archive", gunzipSync(Buffer.from(archive, "base64")));
  const values = createCommandArguments(["-xf", "archive", "-C", "dest", ...flags]);
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const result = await createTarCommand().execute({
    command: "tar", args: values.args, argumentValues: values, cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write(bytes) { stdout.push(new Uint8Array(bytes)); } },
    stderr: { async write(bytes) { stderr.push(new Uint8Array(bytes)); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}

for (const flags of [["-G"], ["-g", "snapshot"]]) {
  for (const [original, full] of Object.entries(reference.full)) {
    for (const [type, delta] of Object.entries(reference.delta)) {
      test(`${flags.join(" ")}: restore ${original} directory replaced by ${type}`, async () => {
        const fs = createMemoryFuseFileSystem();
        try {
          await mkdirFusePath(fs, "/dest");
          assert.deepEqual(await restore(fs, full, flags), { exitCode: 0, stdout: "", stderr: "" });
          assert.deepEqual(await restore(fs, delta, flags), { exitCode: 0, stdout: "", stderr: "" });
          const replacement = await statFusePath(fs, "/dest/tree/sub", { followFinal: false });
          assert.equal(replacement.type, type);
          assert.equal(type === "symlink" ? await readlinkFusePath(fs, "/dest/tree/sub")
            : Buffer.from(await readFuseFile(fs, "/dest/tree/sub")).toString(), type === "symlink" ? "anchor" : "new file");
          assert.equal(Buffer.from(await readFuseFile(fs, "/dest/tree/anchor")).toString(), "anchor");
          assert.notEqual(replacement.ino, (await statFusePath(fs, "/dest/tree/anchor")).ino);
        } finally { await fs.destroy(); }
      });
    }
  }

  test(`${flags.join(" ")}: keep unchanged directories and excluded replacements`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/dest");
      assert.equal((await restore(fs, reference.full.nonempty, flags)).exitCode, 0);
      const directory = await statFusePath(fs, "/dest/tree/sub");
      assert.equal((await restore(fs, reference.full.nonempty, flags)).exitCode, 0);
      assert.equal((await statFusePath(fs, "/dest/tree/sub")).ino, directory.ino);
      for (const delta of Object.values(reference.delta)) {
        assert.deepEqual(await restore(fs, delta, [...flags, "--exclude=tree/sub"]), { exitCode: 0, stdout: "", stderr: "" });
        assert.equal(Buffer.from(await readFuseFile(fs, "/dest/tree/sub/old")).toString(), "old child");
      }
    } finally { await fs.destroy(); }
  });

  test(`${flags.join(" ")}: excluded descendants prevent directory replacement`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, "/dest");
      assert.equal((await restore(fs, reference.full.nonempty, flags)).exitCode, 0);
      const result = await restore(fs, reference.delta.file, [...flags, "--exclude=tree/sub/old"]);
      assert.equal(result.exitCode, 2);
      assert.match(result.stderr, /ENOTEMPTY/);
      assert.equal(Buffer.from(await readFuseFile(fs, "/dest/tree/sub/old")).toString(), "old child");
    } finally { await fs.destroy(); }
  });
}

test("ordinary extraction keeps a nonempty directory instead of recursively replacing it", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, "/dest");
    assert.equal((await restore(fs, reference.full.nonempty, [])).exitCode, 0);
    const result = await restore(fs, reference.delta.file, []);
    assert.equal(result.exitCode, 2);
    assert.match(result.stderr, /ENOTEMPTY/);
    assert.equal(Buffer.from(await readFuseFile(fs, "/dest/tree/sub/old")).toString(), "old child");
  } finally { await fs.destroy(); }
});
