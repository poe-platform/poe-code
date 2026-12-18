import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc responds before stdin closes and shares stdin with read()", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  let output = "";
  let closed = false;
  const stdin = (async function* () {
    try {
      yield Buffer.from('print "number: "; a=read(); a*2\n');
      assert.equal(output, "number: ");
      yield Buffer.from("7\na+1\n");
      assert.equal(output, "number: 14\n8\n");
      yield Buffer.from("quit\n");
      assert.fail("quit must not request more input");
    } finally { closed = true; }
  })();
  const result = await shell.exec("bc", {
    stdin,
    stdout: { async write(bytes) { output += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(output, "number: 14\n8\n");
  assert.equal(closed, true);
});
