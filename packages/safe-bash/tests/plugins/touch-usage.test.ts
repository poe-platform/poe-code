import assert from "node:assert/strict";
import { test } from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { touchCommands } from "../../src/commands/touch/index.js";

test("bundled touch preserves failure status and information option handling", async context => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(touchCommands());
  context.after(() => shell.dispose());
  assert.partialDeepStrictEqual(await shell.exec("touch"), {
    exitCode: 1, stdout: "", stderr: "touch: missing operand\n",
  });
  assert.partialDeepStrictEqual(await shell.exec("touch /new --unknown"), {
    exitCode: 1, stdout: "", stderr: "touch: unrecognized option '--unknown'\n",
  });
  const help = await shell.exec("touch -f --time=atime --help /new");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.equal(help.stderr, "");
  assert.ok(help.stdout.startsWith("Usage: touch "));
  await assert.rejects(statFusePath(fs, "/new"), { code: "ENOENT" });
  assert.partialDeepStrictEqual(await shell.exec("touch -f --time=mtime -d '@123' /new"), {
    exitCode: 0, stdout: "", stderr: "",
  });
  assert.equal((await statFusePath(fs, "/new")).mtimeNs, 123000000000n);
});
