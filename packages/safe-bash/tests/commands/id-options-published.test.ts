import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { idCommands } from "../../src/commands/id/index.js";

test("published id accepts GNU prefixes and obeys POSIX option ordering", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(idCommands());
  t.after(() => shell.dispose());
  for (const command of ["id --us root", "id root -u", "id --group root"]) {
    assert.partialDeepStrictEqual(await shell.exec(command), { exitCode: 0, stdout: "0\n", stderr: "" });
  }
  assert.partialDeepStrictEqual(await shell.exec("id --g"), {
    exitCode: 1, stdout: "",
    stderr: "id: option '--g' is ambiguous; possibilities: '--group' '--groups'\nTry 'id --help' for more information.\n",
  });
  assert.partialDeepStrictEqual(await shell.exec("POSIXLY_CORRECT= id root -u"), {
    exitCode: 1, stdout: "uid=0(root) gid=0(root) groups=0(root)\n", stderr: "id: '-u': no such user\n",
  });
});
