import {describe, expect, it} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory} from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createPandocCommand} from "./command.js";

const inlines = (c: string) => ({t: "MetaInlines", c: [{t: "Str", c}]});
const paragraph = (c: string) => ({t: "Para", c: [{t: "Str", c}]});

for (const mode of ["resident", "retained", "command"]) describe(`YAML block placement (${mode})`, () => {
  async function render(text: string, from = "markdown") {
    const bytes = new TextEncoder().encode(text);
    if (mode === "resident") {
      const result = await convert([{bytes}], {from, to: "json"}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      return JSON.parse(result.text);
    }
    const fs = createMemoryFuseFileSystem();
    let output = "", stderr = "";
    try {
      const sink = {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}};
      if (mode === "retained") await convertToOutput([{bytes}], {from, to: "json"}, {
        workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: sink
      });
      else {
        const result = await createPandocCommand().execute({
          command: "pandoc", cwd: "/", env: {}, fs, args: ["-f", from, "-t", "json"],
          stdin: (async function* () {yield bytes;})(), signal: new AbortController().signal,
          stdout: sink, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
        });
        expect(result.exitCode).toBe(0);
        expect(stderr).toBe("");
      }
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
      return JSON.parse(output);
    } finally {await fs.destroy();}
  }

  it("reads trailing metadata", async () => {
    expect(await render("Body\n\n---\ntitle: Tail\n---\n")).toMatchObject({
      meta: {title: inlines("Tail")}, blocks: [paragraph("Body")]
    });
  });

  it("overrides earlier fields and retains unrelated metadata", async () => {
    expect(await render("---\ntitle: First\nauthor: Ada\n---\n\nBody\n\n---\ntitle: Second\n---\n")).toMatchObject({
      meta: {title: inlines("Second"), author: inlines("Ada")}, blocks: [paragraph("Body")]
    });
  });

  it("combines fields added in the later block", async () => {
    expect(await render("---\ntitle: First\n---\n\nBody\n\n---\ntitle: Second\nauthor: Ada\n---\n")).toMatchObject({
      meta: {title: inlines("Second"), author: inlines("Ada")}, blocks: [paragraph("Body")]
    });
  });

  it("preserves the leading-only control", async () => {
    expect(await render("---\ntitle: First\nauthor: Ada\n---\n\nBody\n")).toMatchObject({
      meta: {title: inlines("First"), author: inlines("Ada")}, blocks: [paragraph("Body")]
    });
  });

  it("preserves body order and document-wide references around metadata", async () => {
    expect(await render("[Before][target]\n\n---\ntitle: Middle\n...\nAfter\n\n[target]: /link\n\n---\ntitle: Last\n...\nEnd\n")).toMatchObject({
      meta: {title: inlines("Last")}, blocks: [
        {t: "Para", c: [{t: "Link", c: [["", [], []], [{t: "Str", c: "Before"}], ["/link", ""]]}]},
        paragraph("After"), paragraph("End")
      ]
    });
  });

  it("replaces a field as a whole and resolves anchors within each document", async () => {
    const text = "---\ntitle: &name First\nauthor: *name\nsettings: {old: true}\n---\n\nBody\n\n---\ntitle: &name Second\nsubject: *name\nsettings: {new: true}\n---\n";
    const document = await render(text);
    expect(document.meta).toEqual({title: inlines("Second"), author: inlines("First"), subject: inlines("Second"),
      settings: {t: "MetaMap", c: {new: {t: "MetaBool", c: true}}}});
    expect(document.blocks).toEqual([paragraph("Body")]);
  });

  it("does not resolve aliases across YAML documents", async () => {
    const document = await render("---\ntitle: &name First\n---\n\nBody\n\n---\nauthor: *name\n---\n");
    expect(document.meta).toEqual({title: inlines("First")});
    expect(document.blocks.length).toBeGreaterThan(1);
  });

  it.each(["markdown-yaml_metadata_block", "gfm", "gfm+yaml_metadata_block"])("honors %s", async from => {
    const document = await render("Body\n\n---\ntitle: Tail\n---\n", from);
    if (from === "gfm+yaml_metadata_block") expect(document).toMatchObject({meta: {title: inlines("Tail")}, blocks: [paragraph("Body")]});
    else {
      expect(document.meta).toEqual({});
      expect(document.blocks[0]).toEqual(paragraph("Body"));
      expect(document.blocks.length).toBeGreaterThan(1);
    }
  });

  it.each([
    "Body\n---\ntitle: Literal\n---\n",
    "```\n\n---\ntitle: Literal\n---\n```\n",
    "<script>\n\n---\ntitle: Literal\n---\n</script>\n",
    "> ---\n> title: Literal\n> ---\n",
    "    ---\n    title: Literal\n    ---\n"
  ])("leaves nonmetadata syntax intact: %j", async text => {
    expect(await render(text)).toEqual(await render(text, "markdown-yaml_metadata_block"));
  });
});
