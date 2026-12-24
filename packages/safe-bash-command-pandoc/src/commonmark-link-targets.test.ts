import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {parseCommonMarkSource} from "./commonmark.js";
import {ExecutionContext} from "./execution.js";

const cases = [
  // Recorded original Pandoc 3.15 JSON target and label, CommonMark example 603.
  {source: "<https://example.com?find=\\*>\n", label: "https://example.com?find=\\*", target: "https://example.com?find=\\*"},
  {source: '[link](<é space "quote" \\x%20%5C>)', label: "link", target: 'é space "quote" \\x%20%5C'},
  {source: '[link][ref]\n\n[ref]: <é space &quot;quote&quot; \\x%20%5C>', label: "link", target: 'é space "quote" \\x%20%5C'},
  {source: '![image](<é space &quot;quote&quot; \\x%20%5C>)', label: "image", target: 'é space "quote" \\x%20%5C', image: true},
  {source: '[link](a\\*b&amp;c%20d)', label: "link", target: "a*b&c%20d"},
];

for (const retained of [false, true]) {
  it.each(cases)(`preserves Pandoc destinations, retained=${retained}: $source`, async ({source, label, target, image}) => {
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
    expect(document.blocks).toEqual([{t: "Para", c: [{t: image ? "Image" : "Link", c: [["", [], []], [{t: "Str", c: label}], [target, ""]]}]}]);
  });
}

it("keeps URI encoding in the direct CommonMark projection", async () => {
  const context = new ExecutionContext("read", {});
  try {
    const document = await parseCommonMarkSource(cases[0]!.source, undefined, context);
    expect(document.blocks).toEqual([{t: "Para", c: [{t: "Link", c: [["", [], []], [{t: "Str", c: cases[0]!.label}], ["https://example.com?find=%5C*", ""]]}]}]);
  } finally {await context.close();}
});

it.each([
  ["commonmark_x", "<https://example.test/é%20>", "https://example.test/é%20"],
  ["gfm", "www.example.test/é%20", "http://www.example.test/é%20"],
  ["markdown", "<https://example.test/é%20>", "https://example.test/%C3%A9%20"],
])("uses the destination rule for %s", async (from, source, target) => {
  const result = await convert([{bytes: new TextEncoder().encode(source)}], {from, to: "json"}, {});
  expect(result.kind).toBe("text");
  if (result.kind === "text") expect(JSON.parse(result.text).blocks[0].c[0].c[2]).toEqual([target, ""]);
});

it("lets the HTML writer escape decoded destinations", async () => {
  const source = '[link](<https://example.test/a b?x="q"&y=%20>)';
  expect(await convert([{bytes: new TextEncoder().encode(source)}], {from: "commonmark", to: "html5"}, {}))
    .toMatchObject({kind: "text", text: '<p><a href="https://example.test/a%20b?x=%22q%22&amp;y=%20">link</a></p>\n'});
});
