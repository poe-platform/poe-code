import assert from "node:assert/strict";
import test from "node:test";
import { gzipCommands } from "../../src/commands/gzip/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published gzip preserves verbose stderr and listing stdout through shell pipelines", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(gzipCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("gzip -v | gunzip", { stdin: "hello\n" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "hello\n");
  assert.equal(result.stderr, "-33.3%\n");

  const listed = await shell.exec("gzip | gzip -lv", { stdin: "hello\n" });
  assert.equal(listed.exitCode, 0);
  assert.equal(listed.stderr, "");
  assert.equal(listed.stdout,
    "method  crc     date  time           compressed        uncompressed  ratio uncompressed_name\n"
    + "defla 363a3020 Jan  1 00:00                  26                   6 -33.3% stdout\n");
});
