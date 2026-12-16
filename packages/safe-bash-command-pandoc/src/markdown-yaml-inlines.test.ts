import {expect, it} from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const markdown = "---\ntitle: Hello *world*\nauthor: Bob\nvalues: [ '**bold**', {label: '`code`'} ]\nnumber: 12\nflag: true\n---\n\nBody.\n";
const str = (c: string) => ({t: "Str", c});
const inlines = (...c: unknown[]) => ({t: "MetaInlines", c});
const expected = {
  title: inlines(str("Hello"), {t: "Space"}, {t: "Emph", c: [str("world")]}),
  author: inlines(str("Bob")),
  values: {t: "MetaList", c: [inlines({t: "Strong", c: [str("bold")]}), {t: "MetaMap", c: {label: inlines({t: "Code", c: [["", [], []], "code"]})}}]},
  number: {t: "MetaString", c: "12"}, flag: {t: "MetaBool", c: true}
};
for (const retained of [false, true]) it(`parses YAML strings as Markdown inlines (retained=${retained})`, async () => {
  const inputs = [{bytes: new TextEncoder().encode(markdown)}];
  let output = "";
  if (retained) await convertToOutput(inputs, {from: "markdown", to: "json"}, {
    workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384},
    output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
  });
  else {
    const result = await convert(inputs, {from: "markdown", to: "json"}, {});
    if (result.kind !== "text") throw new Error("Expected text");
    output = result.text;
  }
  expect(JSON.parse(output).meta).toEqual(expected);
});
for (const retained of [false, true]) it(`reads metadata-only Markdown (retained=${retained})`, async () => {
  for (const ending of ["", "\n", "\n \n"]) {
    const inputs = [{bytes: new TextEncoder().encode("---\ntitle: Bibliography\nnocite: '@*'\n---" + ending)}];
    let output = "";
    if (retained) await convertToOutput(inputs, {from: "markdown", to: "json"}, {
      workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    else {
      const result = await convert(inputs, {from: "markdown", to: "json"}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      output = result.text;
    }
    expect(JSON.parse(output)).toMatchObject({meta: {title: inlines(str("Bibliography")), nocite: inlines(str("@*"))}, blocks: []});
  }
});
for (const retained of [false, true]) it(`honors YAML metadata selection with a document body (retained=${retained})`, async () => {
  for (const from of ["gfm", "gfm+yaml_metadata_block", "markdown-yaml_metadata_block"]) {
    const inputs = [{bytes: new TextEncoder().encode("---\ntitle: Bibliography\n---\n\nBody.")}];
    let output = "";
    if (retained) await convertToOutput(inputs, {from, to: "json"}, {
      workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    else {
      const result = await convert(inputs, {from, to: "json"}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      output = result.text;
    }
    expect(JSON.parse(output).meta).toEqual(from === "gfm+yaml_metadata_block" ? {title: inlines(str("Bibliography"))} : {});
  }
});
it("parses YAML formatting through the public command", async () => {
  let output = "", stderr = "";
  const result = await createPandocCommand().execute({
    command: "pandoc", cwd: "/", env: {}, fs: createMemoryFuseFileSystem(),
    args: ["-f", "markdown", "-t", "json"], stdin: (async function* () {yield new TextEncoder().encode(markdown);})(),
    signal: new AbortController().signal,
    stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode).toBe(0); expect(stderr).toBe("");
  expect(JSON.parse(output).meta).toEqual(expected);
});

for (const retained of [false, true]) it(`honors YAML metadata selection (retained=${retained})`, async () => {
  for (const from of ["gfm", "gfm+yaml_metadata_block", "markdown-yaml_metadata_block"]) {
    const inputs = [{bytes: new TextEncoder().encode("---\ntitle: Test\n---\nBody")}];
    let output = "";
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      try {
        await convertToOutput(inputs, {from, to: "json"}, {workingFiles: {fs, directory: "/", cacheBytes: 16384},
          output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}});
      } finally {await fs.destroy();}
    } else {
      const result = await convert(inputs, {from, to: "json"}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      output = result.text;
    }
    expect(JSON.parse(output).meta).toEqual(from === "gfm+yaml_metadata_block" ? {title: inlines(str("Test"))} : {});
    expect(JSON.stringify(JSON.parse(output).blocks)).toContain("Body");
  }
});
