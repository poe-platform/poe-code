import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {parseCommonMarkSource} from "./commonmark.js";
import {ExecutionContext} from "./execution.js";

// Recorded Pandoc 3.15 JSON for CommonMark 0.31.2 example 13.
const source = "\\\t\\A\\a\\ \\3\\φ\\«\n";
const blocks = [{t: "Para", c: [
  {t: "Str", c: "\\"}, {t: "Space"}, {t: "Str", c: "\\A\\a\\"},
  {t: "Space"}, {t: "Str", c: "\\3\\φ\\«"}
]}];
const preserved = "*a   b* [c   d](url) `e   f`  \ng\\\nh\ni\n\n```\nj   k\n```\n";
const preservedBlocks = [
  {t: "Para", c: [
    {t: "Emph", c: [{t: "Str", c: "a"}, {t: "Space"}, {t: "Str", c: "b"}]}, {t: "Space"},
    {t: "Link", c: [["", [], []], [{t: "Str", c: "c"}, {t: "Space"}, {t: "Str", c: "d"}], ["url", ""]]}, {t: "Space"},
    {t: "Code", c: [["", [], []], "e   f"]}, {t: "LineBreak"},
    {t: "Str", c: "g"}, {t: "LineBreak"}, {t: "Str", c: "h"}, {t: "SoftBreak"}, {t: "Str", c: "i"}
  ]},
  {t: "CodeBlock", c: [["", [], []], "j   k"]}
];

for (const retained of [false, true]) {
  it.each([{source, blocks}, {source: preserved, blocks: preservedBlocks}])(`normalizes Pandoc whitespace, retained=${retained}: $source`, async ({source, blocks}) => {
    const input = {bytes: new TextEncoder().encode(source)}, options = {from: "commonmark", to: "json"};
    let output = "";
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      await convertToOutput([input], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
        async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
      }});
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    } else {
      const result = await convert([input], options, {});
      expect(result.kind).toBe("text");
      if (result.kind === "text") output = result.text;
    }
    const document = JSON.parse(output);
    expect(document.meta).toEqual({});
    expect(document.blocks).toEqual(blocks);
  });
}

it("keeps ordinary spaces in the normative CommonMark projection", async () => {
  const context = new ExecutionContext("read", {});
  try {
    const document = await parseCommonMarkSource("a   b", undefined, context);
    expect(document.blocks).toEqual([{t: "Para", c: [
      {t: "Str", c: "a"}, {t: "Space"}, {t: "Space"}, {t: "Space"}, {t: "Str", c: "b"}
    ]}]);
  } finally {await context.close();}
});
