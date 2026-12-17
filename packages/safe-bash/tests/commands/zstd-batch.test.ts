import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { zstdCommands } from "../../src/commands/zstd/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published zstd supports file lists, recursive mirrors, and flat decompression", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/work" }).use(zstdCommands());
  t.after(() => shell.dispose());
  await mkdirFusePath(fs, "/work/input/sub", { recursive: true });
  await mkdirFusePath(fs, "/work/restored");
  await writeFuseFile(fs, "/work/input/sub/data", Buffer.from("batch contents\n"));
  await writeFuseFile(fs, "/work/files", Buffer.from("input\n"));
  const result = await shell.exec("zstd -qr --filelist=files --output-dir-mirror=encoded && unzstd -qr --output-dir-flat=restored encoded");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/restored/data")).toString(), "batch contents\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/work/input/sub/data")).toString(), "batch contents\n");
  await writeFuseFile(fs, "/work/files", Buffer.from("input/sub/data\n"));
  const piped = await shell.exec("zstd -c --filelist=files | zstdcat");
  assert.equal(piped.exitCode, 0, piped.stderr);
  assert.equal(piped.stderr, "");
  assert.equal(piped.stdout, "batch contents\n");
});
