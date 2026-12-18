import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("published file inspects virtual null bytes only with special-files", async t => {
  const shell = new Shell({ fs: await fixture({ input: "hello\n" }), cwd: "/work" }).use(fileCommands());
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["file -bi /dev/null", "inode/chardevice; charset=binary\n"],
    ["file -bis /dev/null", "inode/x-empty; charset=binary\n"],
    ["file -bi --special-files /dev/null", "inode/x-empty; charset=binary\n"],
    ["file -bis input", "text/plain; charset=us-ascii\n"],
  ]) {
    const result = await shell.exec(command!);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  }
});
