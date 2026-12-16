import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { factorCommands } from "../../src/commands/factor/index.js";
import { FsError } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled factor preserves redirected records after a stdin read error", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(factorCommands());
  context.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("factor > /factors", {
    stdin: (async function* () {
      yield new TextEncoder().encode("12\n");
      throw new FsError("EIO");
    })(),
  });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "factor: standard input: Input/output error\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/factors")), "12: 2 2 3\n");
});
