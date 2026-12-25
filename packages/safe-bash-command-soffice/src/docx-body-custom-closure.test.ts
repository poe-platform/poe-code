import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import measurements from "./fixtures/docx-body-custom-closure/metrics.json" with {type: "json"};

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-body-custom-closure/${name}.docx`, import.meta.url)));
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function convert(input: Uint8Array, format = "pdf", extension = "docx") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${extension}`, input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", `/input.${extension}`]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, `/input.${extension}`), input);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}

// Actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// BEGIN14/END10 remains 10pt; END14 becomes 14pt; an unstyled END inherits 12pt.
// The following Z stays 10pt, and the ordinary second page stays unchanged.
for (const sample of measurements) it(`uses recorded body custom-field closing size: ${sample.name}`, async () => {
  const input = fixture(sample.name);
  assert.equal(hash(input), sample.inputSHA256);
  const pdf = PdfDocument.load(await convert(input));
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, expected] of sample.pages.entries()) {
    const page = pdf.getPage(index), {glyphs} = page.evaluateDisplayList();
    assert.equal(page.width, expected.width); assert.equal(page.height, expected.height);
    assert.equal(glyphs.length, expected.glyphs.length);
    for (const [at, glyph] of glyphs.entries()) {
      const recorded = expected.glyphs[at]!;
      assert.equal(glyph.unicode, recorded.text);
      assert.equal(glyph.fontSize, recorded.size, `page ${index + 1}, glyph ${at}`);
      assert.ok(recorded.font.endsWith(glyph.fontName));
      assert.ok(Math.abs(glyph.matrix[4] - recorded.x) < 0.0001, "field boundary and literal origin");
      assert.ok(Math.abs(page.height - glyph.baselineY - recorded.y) < 0.0001, "closing size controls line baseline");
    }
  }
});

// Exported fields remain editable and preserve their cached text even when
// namespace declarations or serialization details change.
for (const sample of measurements) for (const format of ["odt", "rtf", "txt"] as const)
  it(`preserves editable custom fields (${sample.name}, ${format})`, async () => {
    const output = await convert(fixture(sample.name), format);
    if (format === "txt") {assert.equal(hash(output), sample.editable.txt); return;}
    const text = new TextDecoder().decode(await convert(output, "txt", format));
    assert.equal(text.split("\n").filter(line => line.length).join("\n"), "2Z\nBody page two.");
    if (format === "rtf") {
      assert.ok(new TextDecoder().decode(output).includes('{\\field\\fldlock{\\*\\fldinst DOCPROPERTY "Client Name"}'));
      return;
    }
    const content = readZipArchiveEntries(output).get("content.xml")!;
    const fields = [], nodes = [parseXml(new TextDecoder().decode(content), {retainContent: true})];
    while (nodes.length) {
      const node = nodes.pop()!;
      if (node.localName === "user-defined") fields.push({
        name: node.attributes.find(attribute => attribute.name === "text:name")?.value,
        text: node.content.map(part => part.kind === "text" ? part.text : "").join("")
      });
      nodes.push(...node.children);
    }
    assert.deepEqual(fields, [{name: "Client Name", text: "2"}]);
  });

const properties = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/>';
const run = (text: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
function field(cache: string[], closing: string) {
  return `<w:r><w:rPr><w:sz w:val="36"/></w:rPr><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> DOCPROPERTY &quot;Client Name&quot; \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache.map(run).join("")}<w:r><w:rPr>${closing}</w:rPr><w:fldChar w:fldCharType="end"/></w:r>`;
}
function document(body: string, paragraph = "", styles?: string) {
  const parts = readZipArchiveEntries(fixture("body-complex-end-14"));
  parts.set("word/document.xml", new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${paragraph}${body}</w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`));
  if (styles) parts.set("word/styles.xml", new TextEncoder().encode(styles));
  return createStoredZipArchive(Object.fromEntries(parts));
}

// Derived inheritance controls exercise the existing resolver. Explanatory LO
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1 DomainMapper_Impl.cxx,
// PopFieldContext: inherit character properties from the last (empty) run.
// This source explains the rule; it is not an attestation of the WASM build.
const styles = '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="32"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:sz w:val="36"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Base"/></w:style><w:style w:type="character" w:styleId="Closing"><w:name w:val="Closing"/><w:rPr><w:sz w:val="44"/></w:rPr></w:style></w:styles>';
for (const [label, paragraph, closing, size] of [
  ["document defaults", "", "", 16],
  ["paragraph style chain", '<w:pPr><w:pStyle w:val="Derived"/></w:pPr>', "", 18],
  ["character style", '<w:pPr><w:pStyle w:val="Derived"/></w:pPr>', '<w:rStyle w:val="Closing"/>', 22],
  ["direct override", '<w:pPr><w:pStyle w:val="Derived"/></w:pPr>', '<w:rStyle w:val="Closing"/><w:sz w:val="28"/>', 14]
] as const) it(`resolves custom-field end size through ${label}`, async () => {
  const pdf = PdfDocument.load(await convert(document(run("A") + field(["2"], closing) + run("Z"), paragraph, styles)));
  const {glyphs} = pdf.getPage(0).evaluateDisplayList();
  assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "A2Z");
  assert.deepEqual(glyphs.map(glyph => glyph.fontSize), [10, size, 10]);
});

it("keeps split-cache field advances and adjacent closures independent", async () => {
  const closing = '<w:sz w:val="28"/>';
  const outputs = [];
  for (const cache of [["222"], ["2", "2", "2"]]) {
    const pdf = PdfDocument.load(await convert(document(field(cache, closing) + run("Z") + field(["2"], '<w:sz w:val="20"/>') + run("Z"))));
    const {glyphs} = pdf.getPage(0).evaluateDisplayList();
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "222Z2Z");
    assert.deepEqual(glyphs.map(glyph => glyph.fontSize), [14, 14, 14, 10, 10, 10]);
    assert.ok(Math.abs(glyphs[3]!.matrix[4] - glyphs[0]!.matrix[4] - 23.35) < 0.0001, "one completed field advance");
    assert.ok(Math.abs(glyphs[5]!.matrix[4] - glyphs[4]!.matrix[4] - 5.55) < 0.0001, "following field has its own end size");
    outputs.push(glyphs.map(glyph => [glyph.unicode, glyph.fontSize, ...glyph.matrix]));
  }
  assert.deepEqual(outputs[0], outputs[1]);
});

for (const mode of ["storage", "cancel closure", "cancel publication", "output limit"] as const)
it(`keeps custom-field closure bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(field(["2", "22"], '<w:sz w:val="28"/>') + run("Z")), saved = new TextEncoder().encode("previous PDF");
  const scratch = new Set<unknown>(), fieldStyles = new Set<number>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (bytes.length === 120 && bytes[118]! & 2) {
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const payload = new TextDecoder().decode(await this.read(view.getFloat64(48), view.getFloat64(56)));
      if (payload.includes('"documentField":{"name":"user-defined"')) fieldStyles.add(position + 72);
    }
    if (bytes.length === 8 && fieldStyles.has(position)) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel closure") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", saved);
    const pending = createSofficeCommand({limits: mode === "output limit" ? {maxOutputBytes: 100} : {}}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
    if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
    else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.ok(reached, "exercised closing-marker style update");
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
