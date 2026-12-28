import assert from "node:assert/strict";
import {test} from "node:test";
import {createMemoryFuseFileSystem, writeFuseFile} from "@poe-code/safe-fs/core";
import {Shell} from "../src/shell/index.js";
import {pandocCommands} from "../src/commands/pandoc/index.js";

test("bundled Pandoc keeps single uppercase initials as prose and accepts list spacing", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({fs, cwd: "/"}).use(pandocCommands());
  try {
    // Expected blocks recorded with Pandoc 3.15.
    for (const [source, expected] of [
      ["A. First\n", {t: "Para", c: [{t: "Str", c: "A."}, {t: "Space"}, {t: "Str", c: "First"}]}],
      ["> I. First\n", {t: "BlockQuote", c: [
        {t: "Para", c: [{t: "Str", c: "I."}, {t: "Space"}, {t: "Str", c: "First"}]}
      ]}],
      ...["A.  First\n", "A.\tFirst\n"].map(source => [source, {
        t: "OrderedList", c: [[1, {t: "UpperAlpha"}, {t: "Period"}], [[{t: "Plain", c: [{t: "Str", c: "First"}]}]]]
      }] as const),
      ["II. First\n", {t: "OrderedList", c: [[2, {t: "UpperRoman"}, {t: "Period"}], [[{t: "Plain", c: [{t: "Str", c: "First"}]}]]]}]
    ] as const) {
      await writeFuseFile(fs, "/input.md", new TextEncoder().encode(source));
      const result = await shell.exec("pandoc -f markdown -t json input.md");
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(JSON.parse(result.stdout).blocks, [expected], source);
    }
  } finally {await shell.dispose(); await fs.destroy();}
});
