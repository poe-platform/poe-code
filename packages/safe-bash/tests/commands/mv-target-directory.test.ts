import assert from "node:assert/strict";
import test from "node:test";
import { readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { agentCommands } from "../../src/plugins/index.js";
import { Shell } from "../../src/shell/index.js";
import { fixture } from "./helpers.js";

for (const options of [
  "-t d -t e",
  "-t d -t d",
  "--target-directory=d --target-directory=e",
  "--target-directory=d --target-directory=d",
]) test(`mv rejects repeated target directories without mutation: ${options}`, async context => {
  const files = { a: "source", "d/a": "first destination", "e/a": "second destination" };
  const fs = await fixture(files);
  const shell = new Shell({ fs, cwd: "/work" }).use(agentCommands());
  context.after(() => shell.dispose());
  const result = await shell.exec(`mv ${options} a`);
  // Recorded GNU coreutils 9.7 behavior, including identical target directories.
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "mv: multiple target directories specified\n");
  assert.deepEqual((await readFuseDirectory(fs, "/work")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["a", "d", "e"]);
  for (const directory of ["d", "e"]) {
    assert.deepEqual((await readFuseDirectory(fs, `/work/${directory}`)).map(entry => new TextDecoder().decode(entry.name)), ["a"]);
  }
  for (const [path, contents] of Object.entries(files)) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, `/work/${path}`)), contents);
  }
});
