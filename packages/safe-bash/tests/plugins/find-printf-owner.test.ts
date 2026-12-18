import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find prints numeric owners with string width and precision", async t => {
  const fs = await fixture({ file: "contents", zero: "" });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    const zero = new TextDecoder().decode(args[1]) === "zero";
    return { ...entry, attr: { ...entry.attr, uid: zero ? 0 : 123, gid: zero ? 0 : 45 } };
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find file zero -printf '[%05U][%-5G][%.2U] %f\\n'");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "[  123][45   ][12] file\n[    0][0    ][0] zero\n");
});
