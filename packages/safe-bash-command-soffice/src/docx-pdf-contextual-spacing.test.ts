import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {RetainedOfficeBlocks} from "./retained-office-blocks.js";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const context = (value: string | undefined) => value === undefined ? "" : `<w:contextualSpacing w:val="${value}"/>`;
function source(names: readonly string[], direct: readonly (string | undefined)[], enabled: string | undefined, extra = "", defaults = "", properties: readonly string[] = [], section = "", height = 15840) {
  // Keep the recorded Arial 11pt metrics explicit; this matrix tests spacing,
  // independently of paragraph-style font inheritance.
  const paragraphs = names.map((name, index) => `<w:p><w:pPr>${name ? `<w:pStyle w:val="${name}"/>` : ""}${context(direct[index])}${properties[index] ?? ""}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr><w:t>${["Alpha", "Beta", "Gamma"][index]}</w:t></w:r></w:p>`).join("");
  const styles = ["A", "B"].map(name => `<w:style w:type="paragraph" w:styleId="${name}"${name === "A" ? ' w:default="1"' : ""}><w:pPr><w:spacing w:before="120" w:after="240" w:line="240" w:lineRule="auto"/>${context(enabled)}</w:pPr><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:style>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${paragraphs}<w:sectPr><w:pgSz w:w="12240" w:h="${height}"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/>${section}</w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults>${styles}<w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="A"/></w:style><w:style w:type="paragraph" w:styleId="Sibling"><w:basedOn w:val="A"/></w:style>${extra}</w:styles>`)
  });
}
async function convert(input: Uint8Array, sync = false) {
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
  const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  return PdfDocument.load(files.get("/source.pdf")!);
}
function inspect(pdf: PdfDocument, expected: readonly number[]) {
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0);
  assert.equal(page.width, 612); assert.equal(page.height, 792);
  const lines: {text: string; y: number; x: number}[] = [];
  for (const glyph of page.evaluateDisplayList().glyphs) {
    const y = Math.round((page.height - glyph.baselineY) * 100) / 100;
    if (lines.at(-1)?.y !== y) lines.push({text: "", y, x: glyph.matrix[4]});
    assert.equal(glyph.fontSize, 11);
    lines.at(-1)!.text += glyph.unicode;
  }
  assert.deepEqual(lines.map(line => line.text), ["Alpha", "Beta", "Gamma"]);
  assert.deepEqual(lines.map(line => line.y), expected);
  assert.deepEqual(lines.map(line => line.x), [90.1, 90.1, 90.1]);
}

// Baselines recorded from direct DOCX -> PDF with LibreOffice WASM 2.7.2.
// The mixed flag case suppresses each enabled paragraph's own margin only.
for (const sync of [false, true]) for (const [name, names, direct, enabled, expected] of [
  ["same on", ["A", "A", "A"], [], "1", [88.3, 100.95, 113.6]],
  ["same off", ["A", "A", "A"], [], "0", [88.3, 112.95, 137.6]],
  ["different on", ["A", "B", "A"], [], "1", [88.3, 112.95, 137.6]],
  ["mixed", ["A", "A", "B"], [], "1", [88.3, 100.95, 125.6]],
  ["direct on", ["A", "A", "A"], ["1", "1", "1"], "0", [88.3, 100.95, 113.6]],
  ["direct off", ["A", "A", "A"], ["0", "0", "0"], "1", [88.3, 112.95, 137.6]],
  ["middle off", ["A", "A", "A"], [undefined, "0"], "1", [88.3, 106.95, 131.6]],
  ["inherited", ["Child", "Child", "Child"], [], "1", [88.3, 100.95, 113.6]],
  ["siblings", ["Child", "Sibling", "A"], [], "1", [88.3, 112.95, 137.6]],
  ["default style", ["", "A", "Missing"], [], "1", [88.3, 100.95, 113.6]],
  ["enabled spellings", ["A", "A", "A"], ["on", "true", "1"], "0", [88.3, 100.95, 113.6]],
  ["disabled spellings", ["A", "A", "A"], ["0", "off", "false"], "1", [88.3, 112.95, 137.6]]
] as const) it(`lays out body contextual spacing: ${name} (${sync ? "sync" : "async"})`, async () => {
  inspect(await convert(source(names, direct, enabled), sync), expected);
});

it("honors a style reset ahead of its parent and document defaults", async () => {
  const reset = '<w:style w:type="paragraph" w:styleId="Reset"><w:basedOn w:val="Child"/><w:pPr><w:contextualSpacing w:val="0"/></w:pPr></w:style>';
  inspect(await convert(source(["Reset", "Reset", "Reset"], [], "1", reset, context("1"))), [88.3, 112.95, 137.6]);
});
it("inherits contextual spacing from document defaults", async () => {
  inspect(await convert(source(["Child", "Child", "Child"], [], undefined, "", context("1"))), [88.3, 100.95, 113.6]);
});

for (const sync of [false, true]) {
  for (const [name, properties, section, height] of [
    ["pagination", [], "", 3900],
    ["keep-next measurement", ["", "<w:keepNext/>"], "", 3900],
    ["balanced columns", [], '<w:cols w:num="2" w:space="720"/>', 15840]
  ] as const) it(`uses contextual layout margins for ${name} (${sync ? "sync" : "async"})`, async () => {
    const input = source(["A", "A", "A"], [], "1", "", "", properties, section, height);
    const margins = [
      '<w:spacing w:before="120" w:after="0"/>',
      '<w:spacing w:before="0" w:after="0"/>',
      '<w:spacing w:before="0" w:after="240"/>'
    ].map((margin, index) => margin + (properties[index] ?? ""));
    const control = source(["A", "A", "A"], [], "0", "", "", margins, section, height);
    const actual = await convert(input, sync), expected = await convert(control, sync);
    assert.equal(actual.pageCount, expected.pageCount);
    for (let page = 0; page < expected.pageCount; page++)
      assert.deepEqual(actual.getPage(page).evaluateDisplayList().glyphs, expected.getPage(page).evaluateDisplayList().glyphs);
  });
  it(`keeps explicit page breaks between contextual paragraphs (${sync ? "sync" : "async"})`, async () => {
    const pdf = await convert(source(["A", "A", "A"], [], "1", "", "", ["", "<w:pageBreakBefore/>", "<w:pageBreakBefore/>"]), sync);
    assert.equal(pdf.pageCount, 3);
    for (const [index, text] of ["Alpha", "Beta", "Gamma"].entries()) {
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), text);
      assert.equal(Math.round((792 - glyphs[0]!.baselineY) * 100) / 100, 88.3);
    }
  });
}

for (const mode of ["file", "command", "layout failure", "cancellation"] as const) it(`keeps contextual PDF conversion bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(["A", "A", "A"], [undefined, "0"], "1"), sentinel = encode("previous PDF"), scratch = new Set<unknown>();
  let opened = 0, reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    return write.call(this, position, bytes);
  });
  const spacing = RetainedOfficeBlocks.prototype.paragraphSpacing;
  t.mock.method(RetainedOfficeBlocks.prototype, "paragraphSpacing", async function(this: RetainedOfficeBlocks, ...args: Parameters<typeof spacing>) {
    const result = await spacing.apply(this, args);
    if (result.context?.enabled) {
      reached = true;
      if (mode === "layout failure") throw failure;
      if (mode === "cancellation") controller.abort(failure);
    }
    return result;
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.pdf", sentinel);
    const args = ["--headless", "--convert-to", "pdf", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(PdfDocument.load(await readFuseFile(backing, "/source.pdf")), [88.3, 106.95, 131.6]);
    } else {
      if (mode === "layout failure") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: layout failure"), diagnostic);}
      else await assert.rejects(async () => await pending, error => error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.pdf"), sentinel);
    }
    assert.ok(reached); assert.ok(opened > 0); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["source.docx", "source.pdf"]);
  } finally {await backing.destroy();}
});
