import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {pandocCommands} from "../../src/commands/pandoc/index.js";

test("published pandoc shapes PDF text and preserves logical reading order in shell pipelines", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(pandocCommands());
  const source = "مرحبا بالعالم — שלום עולם — a\u0301 x\u0301";
  const input = new TextEncoder().encode(source);
  try {
    await writeFuseFile(fs, "/input.md", input);
    const result = await shell.exec("pandoc /input.md -o /output.pdf && pandoc /output.pdf -t plain");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, source + "\n");
    assert.deepEqual(await readFuseFile(fs, "/input.md"), input);
    const pdf = await readFuseFile(fs, "/output.pdf");
    shell.use(pandocCommands({replace: true, limits: {glyphs: 1}}));
    const limited = await shell.exec("pandoc /input.md -o /output.pdf");
    assert.equal(limited.exitCode, 7);
    assert.ok(limited.stderr.includes("E_LIMIT"));
    assert.equal(limited.stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/output.pdf"), pdf);
  } finally {await shell.dispose(); await fs.destroy();}
});
