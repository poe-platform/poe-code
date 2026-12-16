import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { numfmtCommands } from "../../src/commands/numfmt/index.js";

test("published numfmt preserves read failures through the shell adapter", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), env: { LC_ALL: "C" } }).use(numfmtCommands());
  context.after(() => shell.dispose());
  const failed = await shell.exec("numfmt --to=iec", {
    stdin: { async *[Symbol.asyncIterator]() {
      yield Buffer.from("1024\n2048");
      throw new FsError("EIO");
    } },
  });
  assert.deepEqual([failed.exitCode, failed.stdout, failed.stderr], [
    1, "1.0K\n2.0K", "numfmt: error reading input: Input/output error\n",
  ]);
  const success = await shell.exec("numfmt --to=iec", { stdin: "1024\n2048" });
  assert.deepEqual([success.exitCode, success.stdout, success.stderr], [0, "1.0K\n2.0K", ""]);
});
