import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, writeFuseFile} from "@poe-code/safe-fs/core";
import {Shell} from "../src/shell/index.js";
import {pandocCommands} from "../src/commands/pandoc/index.js";

test("bundled Pandoc preserves parenthesized ordered lists and the fancy_lists switch", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs, cwd: "/"}).use(pandocCommands());
  try {
    for (const [first, second, style] of [
      ["a", "b", "LowerAlpha"], ["1", "2", "Decimal"],
      ["i", "ii", "LowerRoman"], ["A", "B", "UpperAlpha"]
    ]) {
      await writeFuseFile(fs, "/input.md", new TextEncoder().encode(`(${first}) First\n(${second}) Second\n`));
      const result = await shell.exec("pandoc -f markdown -t json input.md");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout).blocks, [
        {t: "OrderedList", c: [[1, {t: style}, {t: "TwoParens"}], [
          [{t: "Plain", c: [{t: "Str", c: "First"}]}],
          [{t: "Plain", c: [{t: "Str", c: "Second"}]}]
        ]]}
      ]);
      const disabled = await shell.exec("pandoc -f markdown-fancy_lists -t json input.md");
      assert.equal(disabled.exitCode, 0, disabled.stderr);
      assert.equal(JSON.parse(disabled.stdout).blocks[0].t, "Para");
    }
  } finally {await shell.dispose(); await fs.destroy();}
});
