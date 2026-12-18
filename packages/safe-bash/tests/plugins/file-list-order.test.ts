import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file emits completed lists before later option errors", async t => {
  const shell = new Shell({ fs: await fixture({ names: "input\n", input: "hello\n" }), cwd: "/work" })
    .use(fileCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("file -f names --unknown 2>&1");
  assert.equal(result.exitCode, 2);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "input: ASCII text\nfile: unsupported option '--unknown'\n");
});
