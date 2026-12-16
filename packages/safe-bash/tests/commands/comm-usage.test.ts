import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { commCommands } from "../../src/commands/comm/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../src/fs/readonly/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled comm preserves GNU usage diagnostics and ordinary comparisons", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", Buffer.from("a\n"));
  const shell = new Shell({ fs: createReadOnlyFuseFileSystem(fs), env: { LC_ALL: "C" } }).use(commCommands());
  try {
    for (const [args, message] of [
      ["", "missing operand"],
      ["/left", "missing operand after '/left'"],
      ["/left /left extra", "extra operand 'extra'"],
      ["-x", "invalid option -- 'x'"],
      ["--unknown", "unrecognized option '--unknown'"],
      ["--output-delimiter", "option '--output-delimiter' requires an argument"],
    ]) {
      const result = await shell.exec(`comm ${args}`);
      assert.equal(result.exitCode, 1, args);
      assert.equal(result.stdout, "", args);
      assert.equal(result.stderr, `comm: ${message}\nTry 'comm --help' for more information.\n`, args);
    }
    const result = await shell.exec("comm /left /left");
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "\t\ta\n");
    assert.equal(result.stderr, "");
  } finally {
    await shell.dispose();
  }
});
