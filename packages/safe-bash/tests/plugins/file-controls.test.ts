import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("published file controls work through shell dispatch and preserve default classification", async t => {
  const shell = new Shell({ fs: await fixture({ input: '{"a":1}\n' }), cwd: "/work" }).use(fileCommands());
  t.after(() => shell.dispose());
  for (const [command, exitCode, stdout] of [
    ["file -bki input", 0, "application/json\\012- text/plain; charset=us-ascii\n"],
    ["file -bejson input", 0, "ASCII text\n"],
    ["file -b -Pbytes=4 input", 0, "ASCII text, with no line terminators\n"],
    ["file -E missing", 1, "missing: ERROR: cannot stat `missing' (No such file or directory)\n"],
    ["file -bp input", 0, "JSON text data\n"],
    ["file -bi input", 0, "application/json; charset=us-ascii\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, stdout); assert.equal(result.stderr, "");
  }
});
