import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

test("bundled find stops at device boundaries and resets them for each root", async t => {
  const fs = await fixture({ "same/b": "", "sub/a": "" });
  const lookup = fs.lookup.bind(fs);
  t.mock.method(fs, "lookup", async (...args: Parameters<typeof lookup>) => {
    const entry = await lookup(...args);
    return new TextDecoder().decode(args[1]) === "sub"
      ? { ...entry, attr: { ...entry.attr, dev: entry.attr.dev! + 1n } } : entry;
  });
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("find . sub -xdev");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, ".\n./same\n./same/b\n./sub\nsub\nsub/a\n");
  const alias = await shell.exec("find . -mount -maxdepth 1");
  assert.equal(alias.exitCode, 0, alias.stderr);
  assert.equal(alias.stdout, ".\n./same\n./sub\n");
});
