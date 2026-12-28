import {expect, it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const str = (c: string) => ({t: "Str", c});
const para = (...c: unknown[]) => ({t: "Para", c});
const blocks = (...c: unknown[]) => ({t: "MetaBlocks", c});
const inlines = (...c: unknown[]) => ({t: "MetaInlines", c});

// Includes recorded Pandoc 3.15 shapes; the API version is not compared.
const cases = [
  {name: "null list positions", yaml: "x: [Ada, null, Grace]", meta: {x: {t: "MetaList", c: [inlines(str("Ada")), {t: "MetaString", c: ""}, inlines(str("Grace"))]}}},
  {name: "null map values", yaml: "x: null\nvalues: {first: null, nested: {last: ~}}", meta: {x: {t: "MetaString", c: ""}, values: {t: "MetaMap", c: {first: {t: "MetaString", c: ""}, nested: {t: "MetaMap", c: {last: {t: "MetaString", c: ""}}}}}}},
  {name: "null spellings and aliases", yaml: "empty: &empty\nx: [~, Null, NULL, !!null null, *empty]", meta: {empty: {t: "MetaString", c: ""}, x: {t: "MetaList", c: Array.from({length: 5}, () => ({t: "MetaString", c: ""}))}}},
  {name: "empty strings and booleans", yaml: 'x: [Ada, "", Grace, true, false]', meta: {x: {t: "MetaList", c: [inlines(str("Ada")), inlines(), inlines(str("Grace")), {t: "MetaBool", c: true}, {t: "MetaBool", c: false}]}}},
  {name: "literal paragraphs", yaml: "abstract: |\n  First\n  \n  Second", meta: {abstract: blocks(para(str("First")), para(str("Second")))}},
  {name: "literal lines", yaml: "abstract: |\n  First\n  Second", meta: {abstract: blocks(para(str("First"), {t: "SoftBreak"}, str("Second")))}},
  {name: "folded lines", yaml: "abstract: >\n  First\n  Second", meta: {abstract: blocks(para(str("First"), {t: "Space"}, str("Second")))}},
  {name: "title", yaml: "title: Simple", meta: {title: inlines(str("Simple"))}},
  {name: "authors", yaml: "author:\n  - Ada\n  - Grace", meta: {author: {t: "MetaList", c: [inlines(str("Ada")), inlines(str("Grace"))]}}},
  {name: "stripped scalar", yaml: "abstract: |-\n  First", meta: {abstract: inlines(str("First"))}},
  {name: "quoted newline", yaml: 'abstract: "First\\n  "', meta: {abstract: blocks(para(str("First")))}},
  {name: "nested blocks", yaml: "values:\n  - abstract: |\n      First\n      \n      Second", meta: {values: {t: "MetaList", c: [{t: "MetaMap", c: {abstract: blocks(para(str("First")), para(str("Second")))}}]}}},
  {name: "Markdown blocks", yaml: "abstract: |\n  > *First*\n  \n  - Second", meta: {abstract: blocks({t: "BlockQuote", c: [para({t: "Emph", c: [str("First")]})]}, {t: "BulletList", c: [[{t: "Plain", c: [str("Second")]}]]})}}
];

for (const path of ["convert", "convertToOutput", "command"]) it.each(cases)(`preserves $name metadata through ${path}`, async ({yaml, meta}) => {
  const bytes = new TextEncoder().encode(`---\n${yaml}\n---\n\nBody\n`);
  const fs = createMemoryFuseFileSystem();
  let output = "";
  const stdout = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}};
  try {
    if (path === "convert") {
      const result = await convert([{bytes}], {from: "markdown", to: "json"}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      output = result.text;
    } else if (path === "convertToOutput") {
      await convertToOutput([{bytes}], {from: "markdown", to: "json"}, {
        workingFiles: {fs, directory: "/", cacheBytes: 16384},
        output: {...stdout, async close() {}, async abort() {}}
      });
    } else {
      let stderr = "";
      const result = await createPandocCommand().execute({
        command: "pandoc", cwd: "/", env: {}, fs, args: ["-f", "markdown", "-t", "json"],
        stdin: (async function* () {yield bytes;})(), signal: new AbortController().signal,
        stdout, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      expect(result.exitCode).toBe(0); expect(stderr).toBe("");
    }
    const document = JSON.parse(output);
    expect(document.meta).toEqual(meta);
    expect(document.blocks).toEqual([para(str("Body"))]);
  } finally {await fs.destroy();}
});
