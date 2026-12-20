import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { svgoCommands } from "../../src/commands/svgo/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled svgo rejects attached boolean values without changing the input", async t => {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode("<svg><!-- remove --><text>file</text></svg>");
  await writeFuseFile(fs, "/a.svg", source);
  const shell = new Shell({ fs, cwd: "/" }).use(svgoCommands());
  t.after(() => shell.dispose());

  const invalid = await shell.exec("svgo -q --pretty=false a.svg");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.ok(invalid.stderr.includes("--pretty=false"));
  assert.deepEqual(await readFuseFile(fs, "/a.svg"), source);

  const valid = await shell.exec("svgo -q --pretty --indent=2 --input=a.svg");
  assert.equal(valid.exitCode, 0);
  assert.equal(valid.stdout, "");
  assert.equal(valid.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a.svg")), "<svg>\n  <text>file</text>\n</svg>\n");
});
