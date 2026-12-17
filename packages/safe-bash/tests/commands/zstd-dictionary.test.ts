import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { zstdCommands } from "../../src/commands/zstd/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published zstd dictionaries and patch bases compose with shell pipelines", async t => {
  const fs = createMemoryFuseFileSystem();
  const base = "shared dictionary fields and values ".repeat(100);
  await writeFuseFile(fs, "/dict", new TextEncoder().encode(base));
  await writeFuseFile(fs, "/target", new TextEncoder().encode(base.slice(100, 500)));
  const shell = new Shell({ fs }).use(zstdCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("zstd -Ddict -c target | zstdcat -Ddict; zstd --patch-from=dict target -o patch && unzstd --patch-from=dict patch -o restored");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, base.slice(100, 500));
  assert.equal(Buffer.from(await readFuseFile(fs, "/restored")).toString(), base.slice(100, 500));
  assert.equal(Buffer.from(await readFuseFile(fs, "/dict")).toString(), base);
});
