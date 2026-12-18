import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find prints exact inode, device and link-count fields with padding", async t => {
  const fs = await fixture({ file: "contents" });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return { ...entry, attr: { ...entry.attr, ino: 9007199254740993n, dev: 3n, nlink: 2n } };
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find file -printf '[%20i][%-4D][%03n] %f\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "[    9007199254740993][3   ][  2] file\n");
});
