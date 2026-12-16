import assert from "node:assert/strict";
import test from "node:test";
import {readFuseFile, writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {Shell} from "../../src/shell/index.js";
import {pandocCommands} from "../../src/commands/pandoc/index.js";

test("published pandoc reads paragraph columns and preserves output on malformed columns", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({fs}).use(pandocCommands());
  const encode = (text: string) => new TextEncoder().encode(text);
  try {
    await writeFuseFile(fs, "/table.tex", encode(String.raw`\begin{tabular}{@{}p{3cm}*{2}{r}@{}}one & two & three \\ \end{tabular}`));
    const result = await shell.exec("pandoc /table.tex -o /table.json");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "");
    const output = await readFuseFile(fs, "/table.json");
    const block = JSON.parse(new TextDecoder().decode(output)).blocks[0];
    assert.equal(block.t, "Table");
    assert.deepEqual(block.c[2], [
      [{t: "AlignLeft"}, {t: "ColWidthDefault"}],
      [{t: "AlignRight"}, {t: "ColWidthDefault"}],
      [{t: "AlignRight"}, {t: "ColWidthDefault"}]
    ]);
    assert.deepEqual(block.c[4][0][3][0][1].map((cell: unknown[]) => cell[4]), [
      [{t: "Plain", c: [{t: "Str", c: "one"}]}],
      [{t: "Plain", c: [{t: "Str", c: "two"}]}],
      [{t: "Plain", c: [{t: "Str", c: "three"}]}]
    ]);
    await writeFuseFile(fs, "/table.tex", encode(String.raw`\begin{tabular}{p}one \\ \end{tabular}`));
    const failed = await shell.exec("pandoc /table.tex -o /table.json");
    assert.notEqual(failed.exitCode, 0);
    assert.ok(failed.stderr.includes("E_PARSE"));
    assert.equal(failed.stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/table.json"), output);
  } finally {await shell.dispose(); await fs.destroy();}
});
