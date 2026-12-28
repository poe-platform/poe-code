import {describe, expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const inlines = (c: string) => ({t: "MetaInlines", c: [{t: "Str", c}]});
const authors = {t: "MetaList", c: [inlines("Ada"), inlines("Grace")]};
const body = [{t: "Para", c: [{t: "Str", c: "Body"}]}];
const layouts = [
  {name: "simple field", yaml: "title: Simple\n", meta: {title: inlines("Simple")}},
  {name: "unindented author sequence", yaml: "author:\n- Ada\n- Grace\n", meta: {author: authors}},
  {name: "indented author sequence", yaml: "author:\n  - Ada\n  - Grace\n", meta: {author: authors}},
  {name: "quoted key", yaml: '"title": Report\n', meta: {title: inlines("Report")}},
  {name: "Unicode key", yaml: "étiquette: Bonjour\n", meta: {étiquette: inlines("Bonjour")}},
  {name: "blank line between fields", yaml: "title: One\n\nauthor: Ada\n", meta: {title: inlines("One"), author: inlines("Ada")}},
  {name: "comment between fields", yaml: "title: One\n# comment\nauthor: Ada\n", meta: {title: inlines("One"), author: inlines("Ada")}}
];

for (const mode of ["resident", "retained", "command"]) describe(`YAML layouts (${mode})`, () => {
  async function render(text: string, from = "markdown", to = "json") {
    const bytes = new TextEncoder().encode(text);
    if (mode === "resident") {
      const result = await convert([{bytes}], {from, to}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      return result.text;
    }
    const fs = createMemoryFuseFileSystem();
    let output = "", stderr = "";
    try {
      const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}};
      if (mode === "retained") await convertToOutput([{bytes}], {from, to}, {
        workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink
      });
      else {
        const result = await createPandocCommand().execute({
          command: "pandoc", cwd: "/", env: {}, fs, args: ["-f", from, "-t", to],
          stdin: (async function* () {yield bytes;})(), signal: new AbortController().signal,
          stdout: sink, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
        });
        expect(result.exitCode).toBe(0); expect(stderr).toBe("");
      }
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
      return output;
    } finally {await fs.destroy();}
  }

  it.each(layouts)("recognizes $name", async ({yaml, meta}) => {
    expect(JSON.parse(await render(`---\n${yaml}---\n\nBody\n`))).toMatchObject({meta, blocks: body});
  });

  it("recognizes an unindented blank line in a block scalar", async () => {
    const text = "---\nabstract: |\n  First\n\n  Second\n---\n\nBody\n";
    const document = JSON.parse(await render(text));
    // Block-valued metadata semantics are independent of recognizing its envelope.
    expect(document.meta.abstract).toBeDefined();
    expect(JSON.stringify(document.meta.abstract)).toContain("First");
    expect(JSON.stringify(document.meta.abstract)).toContain("Second");
    expect(document.blocks).toEqual(body);
    expect(await render(text, "markdown", "html")).toBe("<p>Body</p>\n");
  });

  it.each(["---", "..."])("accepts the %s closing delimiter at EOF", async marker => {
    expect(JSON.parse(await render(`--- \n# comment\n"title": Report\n${marker} \t`)))
      .toMatchObject({meta: {title: inlines("Report")}, blocks: []});
  });

  it.each([
    "---\n\nBody\n", "---\n\n---\n\nBody\n", "---\nordinary text\n---\n\nBody\n",
    "---\n- Ada\n- Grace\n---\n\nBody\n", "---\ntitle: [invalid\n---\n\nBody\n",
    "---\n# comment\ntitle: Report\n\nBody\n"
  ])("preserves ordinary Markdown or invalid metadata: %j", async text => {
    const document = JSON.parse(await render(text));
    expect(document).toEqual(JSON.parse(await render(text, "markdown-yaml_metadata_block")));
    expect(document.meta).toEqual({});
    expect(document.blocks[0]).toEqual({t: "HorizontalRule"});
  });

  it.each(["gfm", "markdown-yaml_metadata_block", "gfm+yaml_metadata_block"])("honors the extension in %s", async from => {
    const document = JSON.parse(await render('---\n# comment\n"title": Report\n---\n\nBody\n', from));
    if (from === "gfm+yaml_metadata_block") expect(document).toMatchObject({meta: {title: inlines("Report")}, blocks: body});
    else {
      expect(document.meta).toEqual({});
      expect(document.blocks[0]).toEqual({t: "HorizontalRule"});
      expect(document.blocks.at(-1)).toEqual(body[0]);
    }
  });
});
