import {expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {parseCommonMarkSource} from "./commonmark.js";
import {ExecutionContext} from "./execution.js";

// Recorded Pandoc 3.15 JSON RawBlock from CommonMark 0.31.2 example 173.
const source = '<style\n  type="text/css">\n\nfoo\n';
const literal = '<style\n  type="text/css">\n\nfoo\n\n';

for (const retained of [false, true]) {
  it.each([
    [source, literal],
    [source.trimEnd(), literal],
    [literal, literal],
    [source + '</style>\n', source + '</style>\n'],
    ['<style>  a &amp; b  </STYLE>\n', '<style>  a &amp; b  </STYLE>\n']
  ])(`preserves HTML content and normalizes EOF, retained=${retained}: %j`, async (source, expected) => {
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
    expect(document.blocks).toEqual([{t: "RawBlock", c: ["html", expected]}]);
  });
}

it("keeps the normative CommonMark HTML literal unchanged", async () => {
  const context = new ExecutionContext("read", {});
  try {
    const document = await parseCommonMarkSource(source, undefined, context);
    expect(document.blocks).toEqual([{t: "RawBlock", c: ["html", source]}]);
  } finally {await context.close();}
});
