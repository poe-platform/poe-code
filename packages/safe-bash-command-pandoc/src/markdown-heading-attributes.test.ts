import {expect, it} from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import {createStandalonePandocCommand} from "./safe-bash.js";
import {convert, convertToOutput} from "./engine.js";
import type {Inline} from "./ast-types.js";

const inlineCases: {text: string; id: string; node: Inline}[] = [
  {text: "[anchor]{#point}", id: "anchor", node: {t: "Span", c: [["point", [], []], [{t: "Str", c: "anchor"}]]}},
  {text: "[anchor]{.note}", id: "anchor", node: {t: "Span", c: [["", ["note"], []], [{t: "Str", c: "anchor"}]]}},
  {text: "[link](guide.md){#link}", id: "link", node: {t: "Link", c: [["link", [], []], [{t: "Str", c: "link"}], ["guide.md", ""]]}},
  {text: "`code`{.python}", id: "code", node: {t: "Code", c: [["", ["python"], []], "code"]}},
  {text: "![alt](image.png){width=20px}", id: "alt", node: {t: "Image", c: [["", [], [["width", "20px"]]], [{t: "Str", c: "alt"}], ["image.png", ""]]}}
];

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
  it(`reads heading attributes (retained=${retained})`, async () => {
    for (const from of ["markdown", "md", "gfm+header_attributes"]) {
      for (const text of ['# Heading {#custom .loud .extra title="a { b"}\n', '# Heading {#custom .loud .extra title="a { b"}   \n', 'Heading {#custom .loud .extra title="a { b"}\n=======\n']) {
        expect(JSON.parse(await render(text, from)).blocks).toEqual([{t: "Header", c: [1,
          ["custom", ["loud", "extra"], [["title", "a { b"]]], [{t: "Str", c: "Heading"}]
        ]}]);
      }
    }
    expect(await render('# Heading {#custom .loud}\n', "markdown", "html")).toBe('<h1 id="custom" class="loud">Heading</h1>\n');
  });
  it.each(inlineCases)(`keeps inline attributes on $text (retained=${retained})`, async ({text, id, node}) => {
    for (const suffix of ["", " {#heading .section}", "{#heading .section}"]) {
      for (const heading of [`# ${text}${suffix}\n`, `${text}${suffix}\n================\n`]) {
        expect(JSON.parse(await render(heading)).blocks).toEqual([{t: "Header", c: [1,
          suffix ? ["heading", ["section"], []] : [id, [], []], [node]
        ]}]);
      }
    }
  });
  it(`renders heading spans in HTML (retained=${retained})`, async () => {
    expect(await render("# [anchor]{#point}\n", "markdown", "html")).toBe('<h1 id="anchor"><span id="point">anchor</span></h1>\n');
  });
  it(`keeps reference-link attributes and separate heading attributes (retained=${retained})`, async () => {
    for (const image of [false, true]) {
      const text = `${image ? "!" : ""}[anchor][ref]{#point title="a } b"} {#heading}`;
      for (const heading of [`# ${text}\n`, `${text}\n================\n`]) {
        expect(JSON.parse(await render(`${heading}\n[ref]: guide.md\n`)).blocks).toEqual([{t: "Header", c: [1,
          ["heading", [], []], [{t: image ? "Image" : "Link", c: [
            ["point", [], [["title", "a } b"]]], [{t: "Str", c: "anchor"}], ["guide.md", ""]
          ]}]
        ]}]);
      }
    }
  });
  it(`parses multiline setext inlines before heading attributes (retained=${retained})`, async () => {
    expect(JSON.parse(await render('`first\n{#literal}`{.python} {#heading}\n================\n')).blocks).toEqual([
      {t: "Header", c: [1, ["heading", [], []], [{t: "Code", c: [["", ["python"], []], "first {#literal}"]}]]}
    ]);
  });
  it(`respects inline attribute extensions in headings (retained=${retained})`, async () => {
    for (const from of ["markdown-header_attributes", "gfm+inline_code_attributes"]) {
      expect(JSON.parse(await render('# `code`{.python}\n', from)).blocks[0].c[2]).toEqual([
        {t: "Code", c: [["", ["python"], []], "code"]}
      ]);
    }
    expect(JSON.parse(await render('# `code`{.python}\n', "markdown-inline_code_attributes")).blocks[0].c).toEqual([
      1, ["code", ["python"], []], [{t: "Code", c: [["", [], []], "code"]}]
    ]);
    expect(JSON.parse(await render('# [anchor]{#point}\n', "markdown-bracketed_spans")).blocks[0].c).toEqual([
      1, ["point", [], []], [{t: "Str", c: "[anchor]"}]
    ]);
  });
  it.each(["commonmark", "gfm", "markdown-header_attributes"])(`keeps disabled attributes literal in %s (retained=${retained})`, async from => {
    const header = JSON.parse(await render('# Heading {#custom .loud}\n', from)).blocks[0];
    expect(header.c[1]).toEqual([from === "markdown-header_attributes" ? "heading-custom-.loud" : from === "gfm" ? "heading-custom-loud" : "", [], []]);
    expect(header.c[2]).toContainEqual({t: "Str", c: "{#custom"});
  });
  it(`preserves malformed and escaped attributes (retained=${retained})`, async () => {
    for (const text of ['# Heading {invalid}', '# Heading {#custom', String.raw`# Heading \{#custom}`, '# Heading `{#custom}`']) {
      const header = JSON.parse(await render(text, "markdown-auto_identifiers")).blocks[0];
      expect(header.c[1]).toEqual(["", [], []]);
      expect(header.c[2].length).toBeGreaterThan(1);
    }
  });
}

it("reads heading attributes through the standalone command", async () => {
  let output = "";
  const result = await createStandalonePandocCommand().execute({
    args: ["-f", "markdown", "-t", "json"], stdin: [new TextEncoder().encode("# Heading {#custom .loud}\n")],
    signal: new AbortController().signal,
    stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}}, stderr: {async write() {}}
  });
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(output).blocks[0].c).toEqual([1, ["custom", ["loud"], []], [{t: "Str", c: "Heading"}]]);
});

it.each(inlineCases)("keeps heading inline attributes through the command: $text", async ({text, id, node}) => {
  let output = "", diagnostics = "";
  const result = await createStandalonePandocCommand().execute({
    args: ["-f", "markdown", "-t", "json"], stdin: [new TextEncoder().encode(`# ${text}\n`)],
    signal: new AbortController().signal,
    stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}},
    stderr: {async write(bytes) {diagnostics += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode, diagnostics).toBe(0);
  expect(diagnostics).toBe("");
  expect(JSON.parse(output).blocks).toEqual([{t: "Header", c: [1, [id, [], []], [node]]}]);
});
