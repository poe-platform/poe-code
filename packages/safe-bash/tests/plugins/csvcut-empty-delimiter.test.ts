import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { csvcut, csvcutCommands } from "../../src/commands/csvcut/index.js";

test("bundled csvcut keeps comma parsing for empty CLI and SDK delimiters", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(csvcutCommands());
  t.after(() => shell.dispose());
  shell.register({ name: "sdkcut", execute: context => csvcut(context, { dialect: { delimiter: "" } }) });
  for (const command of ["csvcut -d ''", "csvcut --delimiter=", "csvcut --delimiter ''", "sdkcut"]) {
    const result = await shell.exec(command, { stdin: "a,b\nx,y\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "a,b\nx,y\n");
    assert.equal(result.stderr, "");
  }
  const tabs = await shell.exec("csvcut -d '' -t", { stdin: "a\tb\nx\ty\n" });
  assert.equal(tabs.exitCode, 0, tabs.stderr);
  assert.equal(tabs.stdout, "a,b\nx,y\n");
});
