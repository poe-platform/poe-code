import {expect, it} from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import {createStandalonePandocCommand} from "./safe-bash.js";
import {convert, convertToOutput} from "./engine.js";

// Recorded Pandoc 3.15 metadata and blocks; the AST API version is omitted.
const noteParagraph = (text: string) => ({t: "Para", c: [
  {t: "Str", c: "Text"}, {t: "Note", c: [{t: "Para", c: [{t: "Str", c: text}]}]}
]});

for (const retained of [false, true]) {
  async function render(text: string, from = "markdown", to = "json") {
    const input = {bytes: new TextEncoder().encode(text)};
    if (!retained) {
      const result = await convert([input], {from, to}, {});
      if (result.kind !== "text") throw new Error("Expected text");
      return result.text;
    }
    let output = "";
    await convertToOutput([input], {from, to}, {
      workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}
    });
    return output;
  }
  it.each(["markdown", "gfm+footnotes"])(`selects duplicate notes using %s rules (retained=${retained})`, async from => {
    const document = JSON.parse(await render("Text[^x]\n\n[^x]: One\n\n[^x]: Two\n", from));
    expect({meta: document.meta, blocks: document.blocks}).toEqual({
      meta: {}, blocks: [noteParagraph(from === "markdown" ? "Two" : "One")]
    });
  });
  for (const from of ["markdown", "gfm+footnotes"]) {
    it.each(["joined", "file-scope", "unique"])(`resolves %s file notes in ${from} (retained=${retained})`, async mode => {
      const files: Record<string, string> = {
        "one.md": "Text[^x]\n\n[^x]: One\n",
        "two.md": mode === "unique" ? "Text[^y]\n\n[^y]: Two\n" : "Text[^x]\n\n[^x]: Two\n"
      };
      let output = "", errors = "";
      const result = await createStandalonePandocCommand(retained ? {
        workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384}
      } : {}).execute({
        args: ["-f", from, "-t", "json", ...(mode === "file-scope" ? ["--file-scope"] : []), "one.md", "two.md"],
        stdin: [], signal: new AbortController().signal,
        readFile: async path => new TextEncoder().encode(files[path]),
        stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}},
        stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}
      });
      expect(result.exitCode, errors).toBe(0);
      expect(errors).toBe("");
      const document = JSON.parse(output);
      const notes = mode === "joined" ? (from === "markdown" ? ["Two", "Two"] : ["One", "One"]) : ["One", "Two"];
      expect({meta: document.meta, blocks: document.blocks}).toEqual({meta: {}, blocks: notes.map(noteParagraph)});
    });
  }
  it(`resolves footnotes to Note nodes and HTML (retained=${retained})`, async () => {
    const text = "Footnote here[^n].\n\n[^n]: Note *text*.\n\n    Second paragraph.\n";
    const blocks = JSON.parse(await render(text)).blocks;
    expect(blocks).toHaveLength(1);
    expect(blocks[0].c.find((inline: {t: string}) => inline.t === "Note").c).toEqual([
      {t: "Para", c: [{t: "Str", c: "Note"}, {t: "Space"}, {t: "Emph", c: [{t: "Str", c: "text"}]}, {t: "Str", c: "."}]},
      {t: "Para", c: [{t: "Str", c: "Second"}, {t: "Space"}, {t: "Str", c: "paragraph."}]}
    ]);
    expect(await render(text, "markdown", "html")).toContain('class="footnote-ref"');
    expect(await render(text, "markdown", "html")).toContain('class="footnotes footnotes-end-of-document"');
  });
  it(`matches the recorded Pandoc 3.15 default HTML footnote section (retained=${retained})`, async () => {
    // Upstream wraps the opening tag before role; attribute wrapping is not significant.
    const section = '<section id="footnotes" class="footnotes footnotes-end-of-document"\nrole="doc-endnotes">\n<hr />\n<ol>\n';
    const output = await render("Text[^n].\n\n[^n]: Note with *emphasis*.\n", "markdown", "html");
    expect(output).toContain(section.replace("\nrole=", " role="));
    expect(output).toContain('<li id="fn1"><p>Note with <em>emphasis</em>.<a href="#fnref1" class="footnote-back" role="doc-backlink">↩</a></p></li>\n</ol>\n</section>\n');
    expect(await render("Text.\n", "markdown", "html")).toBe("<p>Text.</p>\n");
  });
  it(`preserves undefined, escaped and code references and handles cycles (retained=${retained})`, async () => {
    const result = await render("Missing[^x] `[^n]` \\[^n] real[^n].\n\n[^n]: Self[^n].\n");
    expect(result.split('"t":"Note"')).toHaveLength(2);
    expect(result).toContain("Self[^n].");
  });
  it(`resolves forward, repeated and nested references (retained=${retained})`, async () => {
    const text = "[^a]: Outer[^b].\n\n[^b]: Inner.\n\nRef[^a] again[^a].\n";
    const result = await render(text);
    expect(result.split('"t":"Note"')).toHaveLength(5);
    expect(JSON.parse(result).blocks).toHaveLength(1);
    expect(await render("Text[^n].\n\n[^n]: Note.\n", "gfm+footnotes")).toContain('"t":"Note"');
  });
  it.each(["gfm", "commonmark", "markdown-footnotes"])(`leaves footnotes literal with %s (retained=${retained})`, async from => {
    expect(await render("Text[^n].\n\n[^n]: Note.\n", from)).not.toContain('"t":"Note"');
  });
}

it("converts the standalone footnote reproduction", async () => {
  let output = "", errors = "";
  const result = await createStandalonePandocCommand().execute({
    args: ["-f", "markdown", "-t", "html"],
    stdin: [new TextEncoder().encode("Footnote here[^n].\n\n[^n]: Note text.\n")],
    signal: new AbortController().signal,
    stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {errors += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode).toBe(0);
  expect(errors).toBe("");
  expect(output).toContain('class="footnote-ref"');
  expect(output).toContain('<p>Note text.<a href="#fnref1" class="footnote-back" role="doc-backlink">↩</a></p>');
  expect(output).not.toContain("[^n]");
});
