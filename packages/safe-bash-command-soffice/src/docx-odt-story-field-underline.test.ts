import assert from "node:assert/strict";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const cases = [
  ["thick", '<w:u w:val="thick"/>', "thick"],
  ["inherited thick", '<w:rStyle w:val="ThickEmphasis"/>', "thick"],
  ["reset thick", '<w:rStyle w:val="ThickEmphasis"/><w:u w:val="none"/>', "none"],
  ["single", '<w:u w:val="single"/>', "single"],
  ["double", '<w:u w:val="double"/>', "double"],
  ["plain", "", "none"],
  ["disabled", '<w:u w:val="none"/>', "none"],
  ["inherited", '<w:rStyle w:val="Emphasis"/>', "single"],
  ["inherited double", '<w:rStyle w:val="DoubleEmphasis"/>', "double"],
  ["reset double", '<w:rStyle w:val="DoubleEmphasis"/><w:u w:val="none"/>', "none"],
  ["reset", '<w:rStyle w:val="Emphasis"/><w:u w:val="none"/>', "none"]
] as const;
function source(kind: "header" | "footer", field: "PAGE" | "NUMPAGES", complex: boolean, size = 11, format = "ROMAN") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (content: string, properties = "", points = size) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${points * 2}"/><w:color w:val="123456"/>${properties}</w:rPr>${content}</w:r>`;
  const instruction = field === "PAGE" && format ? `PAGE \\* ${format}` : field;
  const paragraphs = cases.map(([, properties]) => {
    // Uniform field runs isolate writer formatting from closing-run selection.
    const value = complex ? run('<w:fldChar w:fldCharType="begin"/>', properties) + run(`<w:instrText>${instruction}</w:instrText>`, properties) + run('<w:fldChar w:fldCharType="separate"/>', properties) + run("<w:t>99</w:t>", properties) + run('<w:fldChar w:fldCharType="end"/>', properties)
      : `<w:fldSimple w:instr="${instruction}">${run("<w:t>99</w:t>", properties)}</w:fldSimple>`;
    return `<w:p>${run('<w:t xml:space="preserve">Sheet </w:t>', "", 11)}${value}${run('<w:t xml:space="preserve"> done</w:t>', "", 11)}</w:p>`;
  }).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("<w:t>First page</w:t>", "", 11)}</w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p>${run("<w:t>Second page</w:t>", "", 11)}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="ThickEmphasis"><w:rPr><w:u w:val="thick"/></w:rPr></w:style><w:style w:type="character" w:styleId="Emphasis"><w:rPr><w:u w:val="single"/></w:rPr></w:style><w:style w:type="character" w:styleId="DoubleEmphasis"><w:rPr><w:u w:val="double"/></w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}>${paragraphs}</w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}
function inspect(output: Uint8Array, kind: "header" | "footer", field: "PAGE" | "NUMPAGES", size = 11, format = "ROMAN") {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("styles.xml"))))];
  const story = nodes.find(node => node.localName === kind)!;
  const paragraphs = story.children.filter(node => node.localName === "p");
  assert.equal(paragraphs.length, cases.length);
  const properties = (node: XmlElement) => nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))?.children.find(child => child.localName === "text-properties");
  for (const [index, paragraph] of paragraphs.entries()) {
    const fields = [...elements(paragraph)].filter(node => node.localName === "page-number" || node.localName === "page-count");
    assert.equal(fields.length, 1);
    const value = fields[0]!;
    assert.equal(value.localName, field === "PAGE" ? "page-number" : "page-count");
    assert.equal(attr(value, "select-page"), field === "PAGE" ? "current" : undefined);
    assert.equal(attr(value, "num-format"), field === "PAGE" && format ? format === "ROMAN" ? "I" : "i" : undefined);
    assert.equal(attr(value, "fixed"), undefined);
    assert.equal(value.text, "1");
    const parent = [...elements(paragraph)].find(node => node.children.includes(value))!;
    assert.equal(parent.localName, "span", "live field must carry its own character style");
    assert.equal(parent.children.length, 1, "field formatting must not include neighboring text");
    assert.equal(attr(properties(parent)!, "font-size"), `${size}pt`);
    const decoration = properties(parent)!;
    assert.equal(attr(decoration, "font-family"), "Arial");
    assert.equal(attr(decoration, "color"), "#123456");
    const expected = cases[index]![2];
    assert.equal(attr(decoration, "text-underline-style") ?? "none", expected === "none" ? "none" : "solid", cases[index]![0]);
    if (expected !== "none") {
      assert.equal(attr(decoration, "text-underline-type"), expected === "thick" ? "single" : expected, cases[index]![0]);
      assert.equal(attr(decoration, "text-underline-width"), expected === "thick" ? "bold" : "auto");
      assert.equal(attr(decoration, "text-underline-color"), "font-color");
    } else if (cases[index]![0] !== "plain") assert.equal(attr(decoration, "text-underline-style"), "none");
    const adjacent = [...elements(paragraph)].filter(node => node.localName === "span" && (node.text.includes("Sheet") || node.text.includes("done")));
    assert.equal(adjacent.length, 2);
    for (const node of adjacent) {
      assert.equal(attr(properties(node)!, "font-size"), "11pt");
      assert.equal(attr(properties(node)!, "font-family"), "Arial");
      assert.equal(attr(properties(node)!, "text-underline-style"), "none");
    }
  }
}

// Recorded LibreOffice WASM 2.7.2: thick underline is solid/single/bold;
// single/double use the matching type and auto width. Each uses font-color.
// Neighboring Arial 11pt runs stay plain.
for (const kind of ["header", "footer"] as const) for (const complex of [false, true]) for (const field of ["PAGE", "NUMPAGES"] as const) {
  it(`retains ${kind} ${complex ? "complex" : "simple"} ${field} thick/single/double underline through the buffered async API`, async () => {
    const input = source(kind, field, complex), saved = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, kind, field);
    assert.deepEqual(files.get("/source.docx"), saved);
  });
}

for (const field of ["PAGE", "NUMPAGES"] as const) it(`recalculates underlined ${field} after ODT export`, async () => {
  const input = source("footer", field, true, 18, ""), files = new Map([["/source.docx", input]]);
  const exported = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(exported.exitCode, 0, exported.stderr);
  const odt = files.get("/source.odt")!.slice();
  inspect(odt, "footer", field, 18, "");
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.odt", odt);
    let diagnostic = "";
    const rendered = await runSofficeFileCli(["--convert-to", "pdf", "/source.odt"], {filesystem: fs,
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    assert.equal(rendered.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/source.pdf"));
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < 2; page++) {
      const text = pdf.getPage(page).extractText();
      assert.ok(text.includes(`Sheet ${field === "NUMPAGES" ? 2 : page + 1} done`), text);
      assert.ok(!text.includes("99"), text);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), odt);
    assert.deepEqual(files.get("/source.docx"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["file", "command", "storage", "cancel storage", "input limit", "output limit", "cancel publication"] as const) it(`keeps underlined story fields bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("header", "NUMPAGES", true, 18), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<text:page-count>")) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const limits = mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(await readFuseFile(backing, "/source.odt"), "header", "NUMPAGES", 18);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
