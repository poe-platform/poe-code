import { expect, it } from "vitest";
import { crc32, deflateSync } from "node:zlib";
import { PDFDict, PDFDocument, PDFName } from "pdf-lib";
import { convert, writeDocument, createFormatRegistry, createStandalonePandocCommand } from "./index.js";
import { createLuaFilterCapability } from "./lua-filters.js";
import type { Document } from "./index.js";
import { Volume } from "memfs";
import {suppliedDefaultFont} from "safe-bash-pdf-engine";
const document: Document = {blocks: [{t: "Para", c: [{t: "Str", c: "Hello PDF"}]}], resources: [], metadata: {}};
it.each(["**bold**", "*italic*", "~~strikeout~~", "before\n\n---\n\nafter", "| Left | Center | Right |\n| :--- | :---: | ---: |\n| a | b | c |"])("renders basic Markdown PDF content: %s", async source => {
  const result = await convert([{bytes: new TextEncoder().encode(source)}], {from: "gfm", to: "pdf"}, {yield: async () => {}});
  expect(result.kind).toBe("binary");
  expect(result.diagnostics).toEqual([]);
  if (result.kind === "binary") expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
});
it("delivers built-in PDF bytes without an injected writer", async () => {
  expect(createFormatRegistry().resolve("pdf", "write").writer).toBeDefined();
  const result = await convert([{bytes: new TextEncoder().encode("# Title\n\nHello [link](https://example.com).") }], {from: "commonmark", to: "pdf"}, {});
  expect(result.kind).toBe("binary");
  if (result.kind === "binary") expect((await PDFDocument.load(result.bytes)).getPageCount()).toBe(1);
});
it("uses shared PDF budgets and reports unsupported AST rather than projection", async () => {
  await expect(writeDocument(document, {to: "pdf"}, {limits: {glyphs: 1}})).rejects.toMatchObject({code: "E_LIMIT"});
  await expect(writeDocument(document, {to: "pdf"}, {limits: {fonts: 0}})).rejects.toMatchObject({code: "E_LIMIT"});
  await expect(writeDocument({...document, blocks: [{t: "RawBlock", c: ["html", "<custom>x</custom>"]}]}, {to: "pdf"}, {})).rejects.toMatchObject({code: "E_CAPABILITY"});
});
it("preserves supported raw HTML emphasis in PDF", async () => {
  const result = await writeDocument({...document, blocks: [{t: "RawBlock", c: ["html", "<b>x</b>"]}]}, {to: "pdf"}, {});
  if (result.kind !== "binary") throw Error("Expected PDF");
  const pdf = await PDFDocument.load(result.bytes);
  expect(pdf.getPageCount()).toBe(1);
  const fonts = pdf.getPages()[0]!.node.Resources()!.lookup(PDFName.of("Font"), PDFDict);
  const font = pdf.context.lookup(fonts.values()[0], PDFDict);
  // Embedded subsets prepend a six-letter tag to the font's PostScript name.
  expect(font.lookup(PDFName.of("BaseFont"), PDFName).decodeText().split("+").at(-1)).toBe("LiberationSans-Bold");
});
it("publishes PDF through the thin safe-bash adapter into memfs", async () => {
  const volume = Volume.fromJSON({"/input.md": "Hello PDF"});
  const stdout: Uint8Array[] = []; const stderr: Uint8Array[] = [];
  const result = await createStandalonePandocCommand().execute({args: ["-f", "commonmark", "-t", "pdf", "/input.md", "-o", "/output.pdf"], signal: new AbortController().signal, cwd: "/", stdin: [], stdout: {write: async b => {stdout.push(b);}}, stderr: {write: async b => {stderr.push(b);}}, readFile: async path => new Uint8Array(volume.readFileSync(path) as Buffer), writeFile: async (path, bytes) => {volume.writeFileSync(path, bytes);}});
  expect(result.exitCode).toBe(0); expect(stderr).toHaveLength(0); expect(stdout).toHaveLength(0);
  expect((await PDFDocument.load(new Uint8Array(volume.readFileSync("/output.pdf") as Buffer))).getPageCount()).toBe(1);
});
it("adapts rectangular tables and rejects row spans beyond the source grid", async () => {
  const cell = [ ["", [], []], "AlignLeft", 1, 1, document.blocks ] as const;
  const table = {t: "Table", c: [["", [], []], [null, []], [["AlignLeft", {t: "ColWidthDefault"}]], [["", [], []], [[["", [], []], [cell]]]], [], [["", [], []], []]]} as const;
  const result = await writeDocument({...document, blocks: [table]}, {to: "pdf"}, {});
  expect(result.kind).toBe("binary");
  const spanning = {...table, c: [...table.c.slice(0, 3), [["", [], []], [[["", [], []], [[cell[0], cell[1], 2, 1, cell[4]]]]]], table.c[4], table.c[5]]} as unknown as Document["blocks"][number];
  await expect(writeDocument({...document, blocks: [spanning]}, {to: "pdf"}, {})).rejects.toMatchObject({code: "E_AST"});
});

it.each([["a", "c.", "d."], ["A", "C.", "D."], ["i", "iii.", "iv."], ["I", "III.", "IV."]])("preserves %s ordered-list markers in PDF", async (type, first, second) => {
  const source = `<ol type="${type}" start="3"><li>First item</li><li>Second item</li></ol>`;
  const output = await convert([{bytes: new TextEncoder().encode(source)}], {from: "html", to: "pdf"}, {});
  if (output.kind !== "binary") throw Error("Expected PDF");
  const readback = await convert([{bytes: output.bytes}], {from: "pdf", to: "plain"}, {});
  if (readback.kind !== "text") throw Error("Expected text");
  const text = readback.text.replace(/\s+/gu, " ");
  expect(text).toContain(`${first} First item`);
  expect(text).toContain(`${second} Second item`);
});

it.each([
  ["rich cell blocks", '<table><tr><td><h2>Cell heading</h2><pre><code>Code line\n  Indented line</code></pre><ol type="I" start="3"><li>List first</li><li>List second</li></ol><blockquote><p>Quoted cell</p></blockquote><hr><p>After rule</p></td></tr></table>', ["Cell heading", "Code line", "Indented line", "III. List first", "IV. List second", "Quoted cell", "After rule"]],
  ["nested table cells", '<table><tr><td>Outer cell<table><tr><td>Nested left</td><td>Nested right</td></tr></table></td></tr></table>', ["Outer cell", "Nested left", "Nested right"]],
  ["merged cells", '<table><thead><tr><th colspan="2">Wide header</th><th>Side header</th></tr></thead><tbody><tr><td rowspan="2">Tall cell</td><td>Middle cell</td><td>Right cell</td></tr><tr><td colspan="2">Bottom cell</td></tr></tbody></table>', ["Wide header", "Side header", "Tall cell", "Middle cell", "Right cell", "Bottom cell"]],
] as const)("preserves PDF content for %s through the public HTML reader", async (_name, source, labels) => {
  const output = await convert([{bytes: new TextEncoder().encode(source)}], {from: "html", to: "pdf"}, {});
  if (output.kind !== "binary") throw Error("Expected PDF");
  expect(output.diagnostics).toEqual([]);
  expect((await PDFDocument.load(output.bytes)).getPageCount()).toBe(1);
  const readback = await convert([{bytes: output.bytes}], {from: "pdf", to: "plain"}, {});
  if (readback.kind !== "text") throw Error("Expected text");
  const text = readback.text.replace(/\s+/gu, " ");
  for (const label of labels) expect(text).toContain(label);
});
it("advertises only applicable PDF writer options", () => {
  expect(() => createFormatRegistry().validateOptions("pdf", "write", ["pdf"])).not.toThrow();
  expect(() => createFormatRegistry().validateOptions("pdf", "write", ["epub"])).toThrowError(expect.objectContaining({code: "E_OPTION"}));
});
it("adapts nested lists, figures and numbered notes near page boundaries", async () => {
  const result = await writeDocument({...document, blocks: [
    {t: "Header", c: [1, ["", [], []], [{t: "Str", c: "Lists and notes"}]]},
    {t: "BulletList", c: [[{t: "Para", c: [{t: "Str", c: "outer"}]}, {t: "OrderedList", c: [[3, "Decimal", "Period"], [[{t: "Para", c: [{t: "Str", c: "nested"}]}]]]}]]},
    {t: "Figure", c: [["", [], []], [null, [{t: "Para", c: [{t: "Str", c: "Caption"}]}]], [{t: "Para", c: [{t: "Str", c: "Owned figure content"}]}]]},
    ...Array.from({length: 45}, () => document.blocks[0]!),
    {t: "Para", c: [{t: "Str", c: "Boundary note"}, {t: "Note", c: [{t: "Para", c: [{t: "Str", c: "Readable numbered endnote"}]}]}]}
  ]}, {to: "pdf"}, {});
  expect(result.kind).toBe("binary");
  if (result.kind === "binary") expect((await PDFDocument.load(result.bytes)).getPageCount()).toBeGreaterThan(1);
});
it("fails math strictly and diagnoses explicit readable source under lossy", async () => {
  const math: Document = {...document, blocks: [{t: "Para", c: [{t: "Math", c: ["InlineMath", "x^2 + y^2"]}]}]};
  await expect(writeDocument(math, {to: "pdf"}, {})).rejects.toMatchObject({code: "E_CAPABILITY"});
  const result = await writeDocument(math, {to: "pdf", lossy: true}, {});
  expect(result.kind).toBe("binary");
  expect(result.diagnostics.some(d => d.message.includes("math source"))).toBe(true);
});
it("exposes supplied font fallback resources and point page options in SDK and CLI", async () => {
  const page = {width: 220, height: 300, margin: 20}; const font = suppliedDefaultFont();
  const sdk = await writeDocument(document, {to: "pdf", pdfPage: page, pdfFonts: [{bytes: font.bytes, source: "owned.ttf"}]}, {});
  expect(sdk.kind).toBe("binary");
  if (sdk.kind === "binary") expect((await PDFDocument.load(sdk.bytes)).getPages()[0]!.getSize()).toEqual({width: 220, height: 300});
  const volume = Volume.fromJSON({"/in.md": "Hello PDF"}); volume.writeFileSync("/owned.ttf", font.bytes);
  const errors: string[] = [];
  const result = await createStandalonePandocCommand().execute({args: ["-f", "commonmark", "-t", "pdf", "--pdf-page", "220,300,20", "--pdf-font", "/owned.ttf", "/in.md", "-o", "/out.pdf"], signal: new AbortController().signal, cwd: "/", stdin: [], stdout: {write: async () => {}}, stderr: {write: async b => {errors.push(new TextDecoder().decode(b));}}, readFile: async path => new Uint8Array(volume.readFileSync(path) as Buffer), writeFile: async (path, b) => {volume.writeFileSync(path, b);}});
  expect(errors).toEqual([]); expect(result.exitCode).toBe(0);
  expect((await PDFDocument.load(new Uint8Array(volume.readFileSync("/out.pdf") as Buffer))).getPages()[0]!.getSize()).toEqual({width: 220, height: 300});
});
it("validates PDF options and font count before lazy resource acquisition", async () => {
  let acquired = false;
  const input = {chunks: (async function* () {acquired = true; yield new Uint8Array();})()};
  await expect(writeDocument(document, {to: "pdf", pdfFonts: [input]}, {limits: {fonts: 0}})).rejects.toMatchObject({code: "E_LIMIT"});
  expect(acquired).toBe(false);
  const excess = Array.from({length: 3}, () => ({chunks: (async function* () {acquired = true; yield new Uint8Array();})()}));
  await expect(writeDocument(document, {to: "pdf", pdfFonts: excess}, {limits: {fonts: 2}})).rejects.toMatchObject({code: "E_LIMIT"});
  expect(acquired).toBe(false);
  await expect(writeDocument(document, {to: "pdf", pdfPage: {width: 10, height: 10, margin: 20}}, {})).rejects.toMatchObject({code: "E_OPTION"});
  await expect(writeDocument(document, {to: "plain", pdfPage: {width: 200, height: 200, margin: 20}}, {})).rejects.toMatchObject({code: "E_OPTION"});
});
it("admits shared font bytes while streaming before retaining further chunks", async () => {
  const font = suppliedDefaultFont(); let continued = false;
  const source = {chunks: (async function* () {yield font.bytes; continued = true; yield new Uint8Array([0]);})()};
  await expect(writeDocument(document, {to: "pdf", pdfFonts: [source]}, {limits: {binaryBytes: font.bytes.length - 1}})).rejects.toMatchObject({code: "E_LIMIT"});
  expect(continued).toBe(false);
});

it("embeds VFS images with intrinsic dimensions and supports pandoc.List:includes in Lua filters", async () => {
  const chunk = (name: string, payload: Uint8Array) => { const data = Buffer.concat([Buffer.from(name), payload]); const length = Buffer.alloc(4); length.writeUInt32BE(payload.length); const checksum = Buffer.alloc(4); checksum.writeUInt32BE(crc32(data)); return Buffer.concat([length, data, checksum]); }; const header = Buffer.alloc(13); header.writeUInt32BE(4); header.writeUInt32BE(2, 4); header[8] = 8; header[9] = 6; const pixels = Buffer.alloc(34, 255); pixels[0] = 0; pixels[17] = 0; const png = new Uint8Array(Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk("IHDR", header), chunk("IDAT", deflateSync(pixels)), chunk("IEND", new Uint8Array())]));
  const filters = createLuaFilterCapability(async () => new TextEncoder().encode("function Header(h) if not h.classes:includes(\"verified\") then h.classes:insert(\"verified\") end return h end"));
  const resourceFiles = {
    lstat: async (p: string) => {
      if (p === "/") return {type: "directory" as const};
      if (p === "/banner.png") return {type: "file" as const};
      throw Object.assign(new Error("ENOENT"), {code: "ENOENT"});
    },
    readFile: async (p: string) => { if (p === "/banner.png") return png; throw Object.assign(new Error("ENOENT"), {code: "ENOENT"}); },
    mkdir: async () => {},
    writeFile: async () => {}
  };
  const md = new TextEncoder().encode("# Title\n\nParagraph with \"quotes\" and [@smith2024].\n\n![Banner](banner.png)\n");
  const pdfRes = await convert([{bytes: md, base: "/"}], {from: "markdown", to: "pdf", filters: [{kind: "lua", path: "/filter.lua"}]}, {filters, resourceFiles});
  expect(pdfRes.kind).toBe("binary");
  if (pdfRes.kind === "binary") {
    expect(new TextDecoder("latin1").decode(pdfRes.bytes)).toContain("/Subtype /Image");
  }
  const htmlRes = await convert([{bytes: md, base: "/"}], {from: "markdown", to: "html", filters: [{kind: "lua", path: "/filter.lua"}]}, {filters, resourceFiles});
  expect(htmlRes.kind).toBe("text");
  if (htmlRes.kind === "text") {
    expect(htmlRes.text).toContain("verified");
  }
});
