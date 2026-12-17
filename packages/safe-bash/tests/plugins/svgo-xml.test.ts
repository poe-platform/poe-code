import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { svgoCommands } from "../../src/commands/svgo/index.js";

// SVGO 4 rejects invalid XML names and undeclared entities before writing output.
for (const source of ["<svg><1bad/></svg>", "<svg><text>&bogus;</text></svg>"]) {
  test(`published svgo rejects ${source} without changing files`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(svgoCommands());
    t.after(() => shell.dispose());
    const input = new TextEncoder().encode(source);
    const previous = new TextEncoder().encode("previous output");
    await writeFuseFile(fs, "/input.svg", input);
    await writeFuseFile(fs, "/output.svg", previous);
    for (const command of ["svgo -", "svgo /input.svg", "svgo /input.svg -o /output.svg"]) {
      const result = await shell.exec(command, { stdin: source });
      assert.equal(result.exitCode, 1, command);
      assert.equal(result.stdout, "");
      assert.ok(result.stderr.startsWith("svgo: "), result.stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.svg"), input);
      assert.deepEqual(await readFuseFile(fs, "/output.svg"), previous);
    }
  });
}

test("published svgo preserves predefined XML entities", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(svgoCommands());
  t.after(() => shell.dispose());
  const source = "<svg><text>&amp;</text></svg>";
  const result = await shell.exec("svgo -", { stdin: source });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, source);
  assert.equal(result.stderr, "");
});
