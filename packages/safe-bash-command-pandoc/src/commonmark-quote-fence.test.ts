import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import eofCases from "./fixtures/commonmark-quote-eof.json" with {type: "json"};

// Recorded original Pandoc 3.15 output, CommonMark 0.31.2 example 128.
const cases = [
  {source: "> ```\n> aaa\n\nbbb\n", literal: "aaa"},
  {source: "> ```\n> aaa\n>\n>\n\nbbb\n", literal: "aaa\n\n"},
  {source: "> ```\n> aaa\n>\n> ```\n\nbbb\n", literal: "aaa\n"},
  {source: "> ```\n\nbbb\n", literal: ""}
];

for (const retained of [false, true]) {
  for (const from of ["commonmark", "gfm"]) {
    // Recorded original Pandoc 3.15 JSON output, including EOF/blank-line controls.
    it.each(eofCases)(`normalizes quoted EOF, ${from}, retained=${retained}: $name`, async ({source, blocks}) => {
      const input = {bytes: new TextEncoder().encode(source)}, options = {from, to: "json"};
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
  it.each(cases)(`ends quoted fences without losing blank content, retained=${retained}: $source`, async ({source, literal}) => {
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
    expect(document.blocks).toEqual([
      {t: "BlockQuote", c: [{t: "CodeBlock", c: [["", [], []], literal]}]},
      {t: "Para", c: [{t: "Str", c: "bbb"}]}
    ]);
  });
}

it.each(["commonmark", "gfm", "markdown"])("applies %s fence termination before unquoted text", async (from) => {
  const result = await convert([{bytes: new TextEncoder().encode("> ```\n> a\nb\n")}], {from, to: "json"}, {});
  expect(result.kind).toBe("text");
  if (result.kind !== "text") return;
  expect(JSON.parse(result.text).blocks).toEqual(from === "markdown" ? [
    {t: "BlockQuote", c: [{t: "Para", c: [
      {t: "Str", c: "```"}, {t: "SoftBreak"}, {t: "Str", c: "a"}, {t: "SoftBreak"}, {t: "Str", c: "b"}
    ]}]}
  ] : [
    {t: "BlockQuote", c: [{t: "CodeBlock", c: [["", [], []], "a"]}]},
    {t: "Para", c: [{t: "Str", c: "b"}]}
  ]);
});
