import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { grepCommands } from "../../src/commands/grep/index.js";

test("bundled grep excludes directories with trailing slashes through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(grepCommands());
  try {
    await mkdirFusePath(fs, "/dir/nested", { recursive: true });
    for (const file of ["/dir/nested/hidden", "/dir/visible"]) {
      await writeFuseFile(fs, file, new TextEncoder().encode("needle\n"));
    }
    const nested = await shell.exec("grep -r --exclude-dir=nested/// needle /dir/");
    assert.deepEqual({ code: nested.exitCode, stdout: nested.stdout, stderr: nested.stderr }, {
      code: 0, stdout: "/dir/visible:needle\n", stderr: "",
    });
    const operand = await shell.exec("grep -r --exclude-dir=dir/ needle /dir/");
    assert.deepEqual({ code: operand.exitCode, stdout: operand.stdout, stderr: operand.stderr }, {
      code: 1, stdout: "", stderr: "",
    });
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
