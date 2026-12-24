import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";

// Pandoc 3.15 CommonMark reader ASTs; no reference executable is needed.
const cases = JSON.parse(readFileSync(new URL("../conformance/commonmark-whitespace-entities.json", import.meta.url), "utf8")) as {
  input: string; blocks: unknown[];
}[];

for (const retained of [false, true]) {
  it(`bounds and cancels whitespace entity expansion (retained=${retained})`, async () => {
    const input = [{bytes: new TextEncoder().encode("a&#9;".repeat(100))}];
    const output = {async write() {}, async close() {}, async abort() {}};
    const storage = retained ? {workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/"}} : {};
    await expect(convertToOutput(input, {from: "commonmark", to: "json"}, {
      ...storage, output, limits: {nodes: 8}
    })).rejects.toMatchObject({code: "E_LIMIT"});
    const controller = new AbortController();
    await expect(convertToOutput(input, {from: "commonmark", to: "json"}, {
      ...storage, output, signal: controller.signal, yield: async () => {controller.abort();}
    })).rejects.toMatchObject({code: "E_CANCELLED"});
  });
  it.each(cases)(`normalizes CommonMark text entities (retained=${retained}): $input`, async fixture => {
    const input = [{bytes: new TextEncoder().encode(fixture.input)}];
    const options = {from: "commonmark", to: "json"};
    let output = "";
    if (retained) {
      await convertToOutput(input, options, {
        workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384},
        output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
      });
    } else {
      const result = await convert(input, options, {});
      if (result.kind !== "text") throw new Error("Expected JSON");
      output = result.text;
    }
    const actual = JSON.parse(output);
    expect(actual.meta).toEqual({});
    expect(actual.blocks).toEqual(fixture.blocks);
  });
}
