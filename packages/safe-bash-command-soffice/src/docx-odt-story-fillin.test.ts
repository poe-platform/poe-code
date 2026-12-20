import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import references from "./fixtures/docx-odt-story-fillin/expected.json" with {type: "json"};
import pdfReference from "./fixtures/docx-odt-story-fillin/wasm-pdf.json" with {type: "json"};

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
  return {nodes, story, fields: [...elements(story)].filter(node => node.name === "text:text-input"), content: decode(entries.get("content.xml"))};
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Recorded ODT-to-DOCX rereads restore FILLIN in the original story, including
// prompt-only edits to Client contact. Here we check the exported ODT contract;
// no live oracle runs here. Explanatory LibreOffice source
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1: DomainMapper_Impl FIELD_FILLIN
// and txtflde FIELD_ID_TEXT_INPUT retain the hint and current presentation.
// WhichTextPor creates SwTextInputFieldPortion; its GetTextSize and Paint
// keep the answer in a separate portion. PDF coordinates are recorded from
// actual WASM exports of these inputs, not flattened literal-text controls.
for (const reference of references) it(`retains story FILLIN identity and PDF field layout: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-fillin/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    for (const format of ["odt", "pdf"]) {
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/source.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
    }
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    const {nodes, story, fields, content} = inspect(await readFuseFile(fs, "/output/source.odt"), reference.story);
    assert.equal(fields.length, 1);
    assert.deepEqual(Object.fromEntries(fields[0]!.attributes.map(attribute => [attribute.name, attribute.value])), Object.fromEntries(Object.entries(reference.attributes).map(([name, value]) => [`text:${name}`, value])));
    assert.equal(text(fields[0]!), reference.cache);
    assert.equal(fields[0]!.children.length, 0, "Writer imports the cache from direct character data");
    assert.equal(text(story), reference.storyText);
    assert.equal(nodes.filter(node => node.name === "text:text-input").length, 1);
    assert.ok(!content.includes("text-input"));
    assert.ok(!content.includes(reference.cache));
    assert.ok(!content.includes("Ada Lovelace"));
    assert.ok(!text(story).includes("Ada Lovelace"));
    const span = nodes.find(node => node.children.includes(fields[0]!))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-family"), reference.font);
    assert.equal(attr(properties, "fo:font-size"), reference.size);
    const files = new Map([["/source.docx", input]]);
    const txt = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
    assert.equal(txt.exitCode, 0, txt.stderr);
    assert.deepEqual(files.get("/source.txt"), encode(reference.txt));
    const pdf = PdfDocument.load(await readFuseFile(fs, "/output/source.pdf"));
    assert.equal(pdf.pageCount, pdfReference.body.length);
    for (const [index, body] of pdfReference.body.entries()) {
      const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
      assert.equal(page.width, pdfReference.width); assert.equal(page.height, pdfReference.height);
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), pdfReference.story.text + body.text);
      const expected = [
        ...pdfReference.story.x.map(x => ({x, font: pdfReference.story.font, size: pdfReference.story.size,
          baselineY: reference.story === "header" ? pdfReference.story.baselineY.header : pdfReference.story.baselineY.footer})),
        ...body.x.map(x => ({x, font: body.font, size: body.size, baselineY: body.baselineY}))
      ];
      assert.equal(glyphs.length, expected.length);
      for (const [at, glyph] of glyphs.entries()) {
        const recorded = expected[at]!;
        assert.equal(glyph.fontName.split("+").at(-1), recorded.font);
        assert.equal(glyph.fontSize, recorded.size);
        assert.ok(Math.abs(glyph.baselineY - recorded.baselineY) < 0.0001, `page ${index + 1}, glyph ${at}: baseline`);
        assert.ok(Math.abs(glyph.matrix[4] - recorded.x) < 0.0001,
          `page ${index + 1}, glyph ${at}: x ${glyph.matrix[4]} vs WASM ${recorded.x}`);
      }
    }
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (content: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr>${content}</w:r>`;
function source(complex: boolean, instruction = 'FILLIN "R&D <Name>" \\d "Ada Lovelace"', cache = "Old result") {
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
for (const complex of [false, true]) it(`retains story field boundaries, cache and formatting (${complex})`, async () => {
  const files = new Map([["/source.docx", source(complex)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {nodes, story, fields} = inspect(files.get("/source.odt")!, "header");
  assert.equal(fields.length, 2);
  assert.equal(text(story), "Before Old resultOld result After1");
  for (const field of fields) {
    assert.equal(text(field), "Old result");
    assert.equal(field.children.length, 0);
    assert.equal(attr(field, "text:description"), "R&D <Name>");
    const span = nodes.find(node => node.children.includes(field))!;
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
    const properties = style.children.find(node => node.name === "style:text-properties")!;
    assert.equal(attr(properties, "fo:font-weight"), complex ? "normal" : "bold");
    assert.equal(attr(properties, "fo:font-style"), complex ? "italic" : "normal");
  }
});

for (const complex of [false, true]) it(`preserves empty and whitespace-sensitive story caches (${complex})`, async () => {
  for (const cache of ["", " A  & <B> Ω "]) {
    const files = new Map([["/source.docx", source(complex, ' fillin "Family Name" \\* mergeformat '.padEnd(256), cache)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const {story, fields} = inspect(files.get("/source.odt")!, "header");
    assert.equal(fields.length, 2);
    assert.equal(text(story), `Before ${cache}${cache} After1`);
    for (const field of fields) {
      assert.equal(attr(field, "text:description"), "Family Name");
      assert.equal(text(field), cache);
      assert.equal(field.children.length, 0);
    }
  }
});

for (const complex of [false, true]) it(`retains empty and edited story prompts independently of the answer (${complex})`, async () => {
  for (const prompt of ["", "Client contact"]) {
    const files = new Map([["/source.docx", source(complex, `FILLIN "${prompt}" \\d "Ada Lovelace"`, "Grace Hopper")]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const {story, fields} = inspect(files.get("/source.odt")!, "header");
    assert.equal(fields.length, 2);
    assert.equal(text(story), "Before Grace HopperGrace Hopper After1");
    for (const field of fields) {
      assert.equal(attr(field, "text:description") ?? "", prompt);
      assert.equal(text(field), "Grace Hopper");
    }
  }
});

for (const format of ["odt", "pdf"])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps FILLIN story export atomic and releases scratch storage (${format}, ${mode})`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const {readFuseDirectory} = await import("@poe-code/safe-fs/core");
  const {runSofficeFileCli} = await import("./index.js");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-fillin/default-footer-complex.docx", import.meta.url)));
  const saved = encode("previous output"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes(format === "odt" ? "<text:text-input" : '"fillin":"Customer name"')) {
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
    await writeFuseFile(backing, `/source.${format}`, saved);
    const pending = runSofficeFileCli(["--convert-to", format, "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes("storage failure"), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, `/source.${format}`), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", `source.${format}`]);
  } finally {await backing.destroy();}
});

for (const complex of [false, true]) it(`rejects unsupported and oversized story FILLIN instructions atomically (${complex})`, async () => {
  for (const instruction of ['FILLIN', 'FILLIN Name', 'FILLIN "Unclosed', 'FILLIN "Name"'.padEnd(257)]) {
    const input = source(complex, instruction), saved = encode("previous ODT");
    const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.odt"), saved);
  }
});

for (const format of ["odt", "pdf"]) it(`bounds FILLIN story caches during collection (${format})`, async () => {
  const input = source(true, undefined, "cache ".repeat(10000));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", format, "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit on the page"), result.stderr);
  assert.equal(files.has(`/source.${format}`), false);
});
