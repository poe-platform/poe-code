import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {PdfDocument} from "@poe-code/pdf-ast";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-story-sequence/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, kind: string) {
  const entries = readZipArchiveEntries(output);
  const root = parseXml(decode(entries.get("styles.xml")), {retainContent: true}), nodes = [...elements(root)];
  const story = nodes.find(node => node.name === `style:${kind}`)!;
  return {root, nodes, story, fields: [...elements(story)].filter(node => node.name === "text:sequence"), content: decode(entries.get("content.xml"))};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Explicit ARABIC controls retain named increments and stale 77/88/99 caches.
// Actual reference ODT reopening evaluates 1/1/2; changing only the first
// Figure formula to ooow:5 yields 5/1/6. No live oracle runs in these tests.
for (const reference of references) it(`retains named story SEQ fields: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-sequence/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {root, nodes, story, fields, content} = inspect(await readFuseFile(fs, "/output/source.odt"), reference.story);
    assert.deepEqual(fields.map(node => ({name: attr(node, "text:name"), formula: attr(node, "text:formula"), format: attr(node, "style:num-format"), cache: text(node)})), reference.fields);
    assert.equal(story.children[0]!.name, "text:sequence-decls");
    assert.deepEqual(story.children[0]!.children.map(node => [attr(node, "text:name"), attr(node, "text:display-outline-level")]), reference.declarations.map(name => [name, "0"]));
    const body = [...elements(parseXml(content, {retainContent: true}))];
    assert.deepEqual(body.filter(node => node.name === "text:sequence-decl").map(node => attr(node, "text:name")), reference.declarations);
    assert.equal(body.filter(node => node.name === "text:sequence").length, 0);
    assert.equal(attr(root, "xmlns:ooow"), "http://openoffice.org/2004/writer");
    assert.equal(text(story), reference.storyText);
    for (const field of fields) {
      assert.equal(field.children.length, 0, "Writer imports caches as direct character data");
      const span = nodes.find(node => node.children.includes(field))!;
      const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
      const properties = style.children.find(node => node.name === "style:text-properties")!;
      assert.equal(attr(properties, "fo:font-family"), "Arial");
      assert.equal(attr(properties, "fo:font-size"), "12pt");
    }
    const files = new Map([["/source.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.deepEqual(files.get("/source.txt"), encode(reference.txt));
    const pdfResult = await runSofficeCli(["--convert-to", "pdf", "/source.docx"], files);
    assert.equal(pdfResult.exitCode, 0, pdfResult.stderr);
    const pdf = PdfDocument.load(files.get("/source.pdf")!);
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).extractText();
      for (const caption of ["Caption 1: 1 End.", "Caption 2: 1 End.", "Caption 3: 2 End."]) assert.ok(display.includes(caption), display);
    }
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (content: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr>${content}</w:r>`;
function source(complex: boolean, instruction = 'SEQ Figure \\* ARABIC', cache = "Old result") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cached = run(`<w:t xml:space="preserve">${escape(cache.slice(0, 3))}</w:t>`, "<w:b/>") + run(`<w:t xml:space="preserve">${escape(cache.slice(3))}</w:t>`, "<w:b/>");
  const field = complex ? run('<w:fldChar w:fldCharType="begin"/>') + run(`<w:instrText>${escape(instruction.slice(0, 8))}</w:instrText>`) + run(`<w:instrText>${escape(instruction.slice(8))}</w:instrText>`) + run('<w:fldChar w:fldCharType="separate"/>') + cached + run('<w:fldChar w:fldCharType="end"/>', "<w:i/>")
    : `<w:fldSimple w:instr="${escape(instruction)}">${cached}</w:fldSimple>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("<w:t>Body</w:t>")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="story.xml"/></Relationships>'),
    "word/story.xml": encode(`<w:hdr ${ns}><w:p>${run('<w:t xml:space="preserve">Before </w:t>')}${field}${field}${run('<w:t xml:space="preserve"> After</w:t>', complex ? "<w:i/>" : "<w:b/>")}<w:fldSimple w:instr="PAGE">${run("<w:t>99</w:t>")}</w:fldSimple></w:p></w:hdr>`)
  });
}
for (const complex of [false, true]) for (const formula of ["7", "Figure"]) it(`retains adjacent SEQ boundaries, split caches and closure formatting (${complex}, ${formula})`, async () => {
  const files = new Map([["/source.docx", source(complex, formula === "7" ? 'SEQ Figure \\r 7 \\* roman' : 'SEQ Figure \\* roman \\c'.padEnd(256))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, story, fields} = inspect(files.get("/source.odt")!, "header");
  assert.equal(fields.length, 2);
  assert.equal(text(story), "Before Old resultOld result After1");
  for (const field of fields) {
    assert.equal(text(field), "Old result");
    assert.equal(field.children.length, 0);
    assert.equal(attr(field, "text:name"), "Figure");
    assert.equal(attr(field, "text:formula"), `ooow:${formula}`);
    assert.equal(attr(field, "style:num-format"), "i");
    const span = nodes.find(node => node.children.includes(field))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-weight"), complex ? "normal" : "bold");
    assert.equal(attr(properties, "fo:font-style"), complex ? "italic" : "normal");
  }
});

for (const complex of [false, true]) it(`preserves empty and whitespace-sensitive story caches (${complex})`, async () => {
  for (const cache of ["", " A  & <B> Ω "]) for (const instruction of [' SEQ Figure \\r 0 \\* ALPHABETIC ', ' SEQ Figure \\c \\* ALPHABETIC ']) {
    const files = new Map([["/source.docx", source(complex, instruction.padEnd(256), cache)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const {story, fields} = inspect(files.get("/source.odt")!, "header");
    assert.equal(fields.length, 2);
    assert.equal(text(story), `Before ${cache}${cache} After1`);
    for (const field of fields) {
      assert.equal(attr(field, "text:name"), "Figure");
      assert.equal(text(field), cache);
      assert.equal(field.children.length, 0);
    }
  }
});

it("declares each counter once per story and document, including story tables and variants", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  const caption = (name: string) => `<w:fldSimple w:instr="SEQ ${name} \\* ARABIC">${run("<w:t>77</w:t>")}</w:fldSimple>`;
  const header = `<w:hdr ${ns}><w:p>${caption("Figure")}${caption("Figure")}</w:p><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr><w:p>${caption("Chart")}</w:p></w:tc></w:tr></w:tbl></w:hdr>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${caption("Figure")}${caption("Body")}</w:p><w:sectPr><w:titlePg/><w:headerReference w:type="default" r:id="h"/><w:headerReference w:type="first" r:id="h"/><w:headerReference w:type="even" r:id="h"/><w:footerReference w:type="default" r:id="f"/></w:sectPr></w:body></w:document>`),
    "word/settings.xml": encode(`<w:settings ${ns}><w:evenAndOddHeaders/></w:settings>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="h" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header.xml"/><Relationship Id="f" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer.xml"/></Relationships>'),
    "word/header.xml": encode(header),
    "word/footer.xml": encode(`<w:ftr ${ns}><w:p>${caption("Table")}${caption("Figure")}</w:p></w:ftr>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  for (const kind of ["header", "header-left", "header-first", "footer"]) {
    const {story, fields, content} = inspect(output, kind);
    const names = kind === "footer" ? ["Table", "Figure"] : ["Figure", "Chart"];
    assert.deepEqual(story.children[0]!.children.map(node => attr(node, "text:name")), names);
    assert.deepEqual(fields.map(node => attr(node, "text:name")), kind === "footer" ? names : ["Figure", "Figure", "Chart"]);
    const body = [...elements(parseXml(content, {retainContent: true}))];
    assert.deepEqual(body.filter(node => node.name === "text:sequence-decl").map(node => attr(node, "text:name")).sort(), ["Body", "Chart", "Figure", "Table"]);
    assert.deepEqual(body.filter(node => node.name === "text:sequence").map(node => attr(node, "text:name")), ["Figure", "Body"]);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps sequence story export atomic and releases scratch storage (${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-sequence-format/roman-footer-complex.docx", import.meta.url)));
  const saved = encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:num-format="I"')) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

for (const complex of [false, true]) it(`rejects unsupported and oversized story sequence instructions atomically (${complex})`, async () => {
  for (const instruction of ['SEQ', 'SEQ Figure \\r 7+1 \\* ARABIC', 'SEQ Figure \\r', 'SEQ Figure \\r 7.5', 'SEQ Figure \\r -', 'SEQ Figure \\r 7 \\r 8', 'SEQ Figure \\r 7 \\c', 'SEQ Figure \\r 7 \\* ARABIC'.padEnd(257), 'SEQ Figure \\c extra', 'SEQ Figure \\c \\c', 'SEQ Figure \\c \\r 7', 'SEQ Figure \\c \\* Roman', 'SEQ Figure+1 \\c', 'SEQ Figure \\c'.padEnd(257), 'SEQ Figure \\* Roman', 'SEQ Figure \\* __proto__', 'SEQ Figure \\* roman \\* ROMAN', 'SEQ Figure \\* ROMAN'.padEnd(257), 'SEQ Figure extra', 'SEQ Figure+1 \\* ARABIC', 'SEQ Figure \\* ARABIC'.padEnd(257)]) {
    const input = source(complex, instruction), saved = encode("previous ODT");
    const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.odt"), saved);
  }
});

it("bounds sequence story caches during collection", async () => {
  const input = source(true, 'SEQ Figure \\c \\* ROMAN', "cache ".repeat(10000));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit on the page"), result.stderr);
  assert.equal(files.has("/source.odt"), false);
});
