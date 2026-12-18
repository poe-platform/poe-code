import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("published file emits each filename-list result before reading another name", async t => {
  const shell = new Shell({ fs: await fixture({ input: "hello\n", longer: "{}\n" }), cwd: "/work" })
    .use(fileCommands());
  t.after(() => shell.dispose());
  let output = "";
  const result = await shell.exec("file --no-buffer -f -", {
    stdin: (async function* () {
      yield Buffer.from("input\n");
      assert.equal(output, "input: ASCII text\n");
      yield Buffer.from("longer\n");
    })(),
    stdout: { async write(bytes) { output += Buffer.from(bytes).toString(); } },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(output, "input: ASCII text\nlonger: JSON text data\n");
});
