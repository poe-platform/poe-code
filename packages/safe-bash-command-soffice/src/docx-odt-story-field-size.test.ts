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
function source(kind: "header" | "footer", field: "PAGE" | "NUMPAGES", complex: boolean, size: number, format = "ROMAN") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const run = (content: string, points = size) => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${points * 2}"/></w:rPr>${content}</w:r>`;
  const instruction = field === "PAGE" && format ? `PAGE \\* ${format}` : field;
  // Uniform field runs deliberately leave cached-result/end-run precedence out of this serialization test.
  const value = complex ? run('<w:fldChar w:fldCharType="begin"/>') + run(`<w:instrText>${instruction}</w:instrText>`) + run('<w:fldChar w:fldCharType="separate"/>') + run("<w:t>99</w:t>") + run('<w:fldChar w:fldCharType="end"/>')
    : `<w:fldSimple w:instr="${instruction}">${run("<w:t>99</w:t>")}</w:fldSimple>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("<w:t>First page</w:t>", 11)}</w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p>${run("<w:t>Second page</w:t>", 11)}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} ${ns}><w:p>${run('<w:t xml:space="preserve">Sheet </w:t>', 11)}${value}${run('<w:t xml:space="preserve"> done</w:t>', 11)}</w:p></w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}
function inspect(output: Uint8Array, kind: "header" | "footer", field: "PAGE" | "NUMPAGES", size: number, format = "ROMAN") {
  const entries = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(entries.get("styles.xml"))))];
  const story = nodes.find(node => node.localName === kind)!;
  const fields = [...elements(story)].filter(node => node.localName === "page-number" || node.localName === "page-count");
  assert.equal(fields.length, 1);
  assert.equal(fields[0]!.localName, field === "PAGE" ? "page-number" : "page-count");
  assert.equal(attr(fields[0]!, "select-page"), field === "PAGE" ? "current" : undefined);
  assert.equal(attr(fields[0]!, "num-format"), field === "PAGE" && format ? format === "ROMAN" ? "I" : "i" : undefined);
  assert.equal(attr(fields[0]!, "fixed"), undefined);
  const parent = [...elements(story)].find(node => node.children.includes(fields[0]!))!;
  const properties = (node: XmlElement) => nodes.find(style => style.localName === "style" && attr(style, "name") === attr(node, "style-name"))?.children.find(child => child.localName === "text-properties");
  assert.equal(parent.localName, "span", "live field must carry its own character style");
  assert.equal(attr(properties(parent)!, "font-size"), `${size}pt`);
  const adjacent = [...elements(story)].filter(node => node.localName === "span" && (node.text.includes("Sheet") || node.text.includes("done")));
  assert.equal(adjacent.length, 2);
  for (const node of adjacent) {
    assert.equal(attr(properties(node)!, "font-size"), "11pt");
    assert.equal(attr(properties(node)!, "font-family"), "Arial");
  }
}

// Recorded LibreOffice WASM controls: simple/complex PAGE at 8/11/12/18/24pt,
// NUMPAGES at 8/18pt, with adjacent Arial 11pt text in both stories.
for (const kind of ["header", "footer"] as const) for (const complex of [false, true]) for (const field of ["PAGE", "NUMPAGES"] as const) for (const size of field === "PAGE" ? [8, 11, 12, 18, 24] : [8, 18]) {
  it(`retains ${kind} ${complex ? "complex" : "simple"} ${field} size ${size}pt`, async () => {
    const input = source(kind, field, complex, size), saved = input.slice(), files = new Map([["/source.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    inspect(files.get("/source.odt")!, kind, field, size);
    assert.deepEqual(files.get("/source.docx"), saved);
  });
}

for (const field of ["PAGE", "NUMPAGES"] as const) it(`recalculates styled ${field} after ODT export`, async () => {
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

for (const mode of ["file", "command", "storage", "cancel storage", "input limit", "output limit", "cancel publication"] as const) it(`keeps sized story fields bounded and output atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source("header", "NUMPAGES", false, 18), saved = encode("previous ODT"), scratch = new Set<unknown>();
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
