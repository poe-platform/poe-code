import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { idCommands } from "../../src/commands/id/index.js";

test("published id preserves NUL-delimited group records through the shell", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(idCommands({ uid: 1000 }));
  t.after(() => shell.dispose());
  for (const [command, stdout, exitCode, stderr] of [
    ["id -Gz root sandbox", "0\0\0" + "1000\0\0", 0, ""],
    ["id -Gz root missing", "0\0\0", 1, "id: 'missing': no such user\n"],
    ["id -Gz root", "0\0", 0, ""],
  ] as const) {
    assert.partialDeepStrictEqual(await shell.exec(command), { exitCode, stdout, stderr });
  }
});
