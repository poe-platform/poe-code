import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {Shell} from "../../src/shell/index.js";
import {createMemoryFuseFileSystem} from "../../src/fs/memory/index.js";
import {yqCommands} from "../../src/commands/yq/index.js";

test("bundled yq preserves scalar headers through Shell", async () => {
  const shell = new Shell({fs: createMemoryFuseFileSystem()}).use(yqCommands());
  try {
    const result = await shell.exec("yq '.'", {stdin: "# header\nvalue\n"});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "# header\nvalue\n", ""]);
    const disabled = await shell.exec("yq --header-preprocess=false '.'", {stdin: "# header\nvalue\n"});
    assert.deepEqual([disabled.exitCode, disabled.stdout, disabled.stderr], [0, "value\n", ""]);
  } finally { await shell.dispose(); }
});

test("bundled yq retains an unmarked Markdown heading during an in-place edit", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs, cwd: "/"}).use(yqCommands());
  try {
    await writeFuseFile(fs, "/input.md", new TextEncoder().encode("# Heading\nbody\n"));
    const result = await shell.exec('yq --front-matter=process -i \'.field = "x"\' /input.md');
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/input.md")), "# Heading\nbody\n");
  } finally { await shell.dispose(); }
});
