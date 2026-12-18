import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { findCommands } from "../../src/commands/find/index.js";
import { fixture } from "../commands/helpers.js";

for (const reset of [false, true]) test(`bundled find handles a disappearing deletion target: reset=${reset}`, async t => {
  const fs = await fixture({ a: "a", b: "b" });
  const unlink = fs.unlink!.bind(fs);
  fs.unlink = async (...args) => {
    if (new TextDecoder().decode(args[1]) === "a") await unlink(...args);
    return unlink(...args);
  };
  const shell = new Shell({ fs, cwd: "/work" }).use(findCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec(`find . -mindepth 1 -ignore_readdir_race ${reset ? "-noignore_readdir_race" : ""} -delete -print`);
  assert.equal(result.exitCode, reset ? 1 : 0, result.stderr);
  assert.equal(result.stdout, reset ? "./b\n" : "./a\n./b\n");
  if (reset) assert.match(result.stderr, /ENOENT/u);
  else assert.equal(result.stderr, "");
});
