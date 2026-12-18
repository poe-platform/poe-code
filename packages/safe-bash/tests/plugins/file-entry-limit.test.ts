import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { fileCommands } from "../../src/commands/file/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled file stops filename input at the entry limit", async t => {
  const shell = new Shell({ fs: await fixture({}), cwd: "/work" })
    .use(fileCommands({ limits: { maxEntries: 1 } }));
  t.after(() => shell.dispose());
  let pulls = 0;
  let closed = false;
  const stdin = (async function* () {
    try {
      pulls++;
      yield Buffer.from("one\ntwo\n");
      pulls++;
      throw new Error("list tail consumed");
    } finally { closed = true; }
  })();
  const result = await shell.exec("file -f -", { stdin });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "file: entry limit exceeded\n");
  assert.equal(pulls, 1);
  assert.equal(closed, true);
});
