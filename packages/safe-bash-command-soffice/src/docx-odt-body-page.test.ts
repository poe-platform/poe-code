import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-body-page/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  for (const node of manifest.filter(node => node.localName === "file-entry")) {
    const path = attr(node, "full-path")!;
    if (path !== "/") assert.ok(parts.has(path), path);
  }
  for (const node of [...content, ...styles]) for (const attribute of ["style-name", "master-page-name", "page-layout-name"]) {
    const name = attr(node, attribute);
    if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
  }
  return {content, fields: content.filter(node => ["page-number", "page-count"].includes(node.localName)), paragraphs: content.filter(node => node.localName === "p").map(text).filter(Boolean)};
}

// Recorded LibreOffice WASM 2.7.2 exports PAGE as text:page-number selecting the current page,
// and NUMPAGES as text:page-count. Both supplied field forms have deliberately stale cached 99 values.
for (const kind of ["page-simple", "page-complex", "numpages-simple", "numpages-complex", "literal-plain"])
for (const pages of kind === "literal-plain" ? [1] : [1, 2])
it(`preserves supplied ${kind} fields across ${pages} ODT pages`, async () => {
  const input = fixture(`${kind}-${pages}`), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const {content, fields, paragraphs} = inspect(files.get("/source.odt")!);
  assert.equal(fields.length, kind === "literal-plain" ? 0 : pages);
  assert.deepEqual(paragraphs, Array.from({length: pages}, (_, index) => `Sheet ${index + 1}: ${kind === "literal-plain" ? "99" : "1"} done`));
  for (const field of fields) {
    assert.equal(field.localName, kind.startsWith("numpages") ? "page-count" : "page-number");
    assert.equal(attr(field, "select-page"), kind.startsWith("numpages") ? undefined : "current");
    assert.equal(text(field), "1");
    const span = content.find(node => node.localName === "span" && node.children.includes(field))!;
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size"), "12pt");
  }
  assert.equal(content.filter(node => attr(node, "break-before") === "page").length, pages - 1);
});

for (const [route, kind] of [["file", "page"], ["command", "page"], ["file", "numpages"], ["command", "numpages"]] as const) it(`preserves live ${kind} fields through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = fixture(`${kind}-complex-2`);
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.odt", encode("previous"));
    const args = ["--headless", "--convert-to", "odt:writer8", "--outdir", "/", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).fields.map(field => field.localName), Array(2).fill(kind === "page" ? "page-number" : "page-count"));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("keeps adjacent and uncached fields at their exact ranges across streamed Unicode text", async () => {
  const prefix = "é &amp; ".repeat(4000), suffix = " tail 99";
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const field = (instruction: string) => `<w:fldSimple w:instr="${instruction}"><w:r><w:rPr><w:b/><w:i/><w:sz w:val="32"/></w:rPr><w:t>99</w:t></w:r></w:fldSimple>`;
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run(prefix)}${field("PAGE")}${field("PAGE")}${field("NUMPAGES")}${field("NUMPAGES")}<w:fldSimple w:instr="PAGE"/><w:fldSimple w:instr="NUMPAGES"/>${run(suffix)}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {content, fields, paragraphs} = inspect(files.get("/source.odt")!);
  assert.deepEqual(fields.map(field => field.localName), ["page-number", "page-number", "page-count", "page-count", "page-number", "page-count"]);
  assert.deepEqual(fields.map(text), Array(6).fill("1"));
  assert.deepEqual(paragraphs, [prefix.replaceAll("&amp;", "&") + "111111" + suffix]);
  for (const field of fields.slice(0, 4)) {
    const span = content.find(node => node.localName === "span" && node.children.includes(field))!;
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-weight"), "bold");
    assert.equal(attr(properties, "font-style"), "italic");
    assert.equal(attr(properties, "font-size"), "16pt");
  }
});

it("recalculates exported total-page fields when the ODT gains another page", async () => {
  const files = new Map<string, Uint8Array>([["/source.docx", fixture("numpages-complex-2")]]);
  const exported = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(exported.exitCode, 0, exported.stderr);
  const odt = files.get("/source.odt")!;
  const parts = readZipArchiveEntries(odt);
  // An ordinary editor can add a page without modifying either total-page field.
  parts.set("content.xml", encode(decode(parts.get("content.xml"))
    .replace("</office:automatic-styles>", '<style:style style:name="AddedPage" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style></office:automatic-styles>')
    .replace("</office:text>", '<text:p text:style-name="AddedPage">Added page, literal 99</text:p></office:text>')));
  const edited = createStoredZipArchive(Object.fromEntries(parts));
  inspect(edited);
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [input, pages] of [[odt, 2], [edited, 3]] as const) {
      await writeFuseFile(fs, "/source.odt", input);
      const result = await runSofficeFileCli(["--convert-to", "pdf", "/source.odt"], {
        filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
      });
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/source.pdf"));
      assert.equal(pdf.pageCount, pages);
      assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).filter(Boolean).join("\n")), [
        `Sheet 1: ${pages} done`, `Sheet 2: ${pages} done`, ...(pages === 3 ? ["Added page, literal 99"] : [])
      ]);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), input);
    }
  } finally {await fs.destroy();}
});

for (const formatted of [false, true]) for (const mode of ["input limit", "output limit", "cancel"] as const) it(`preserves ${formatted ? "formatted PAGE" : "total-page"} input and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = formatted ? formattedPage(true, "PAGE \\* roman") : fixture("numpages-complex-2"), saved = encode("previous");
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {
      filesystem: mode === "cancel" ? {...fs, async publish(...args) {controller.abort(failure); return fs.publish!(...args);}} : fs,
      signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

for (const complex of [false, true]) for (const [instruction, format] of [
  ["PAGE", undefined], ["PAGE \\* MERGEFORMAT", undefined],
  ["PAGE \\* roman", "i"], ["PAGE \\* ROMAN", "I"],
  ["PAGE \\* alphabetic", "a"], ["PAGE \\* Arabic", "1"],
] as const) it(`retains ${instruction} in ${complex ? "complex" : "simple"} body fields`, async () => {
  const input = formattedPage(complex, instruction), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const {fields, paragraphs} = inspect(files.get("/source.odt")!);
  assert.equal(fields.length, 2);
  assert.deepEqual(fields.map(field => attr(field, "num-format")), [format, format]);
  assert.ok(fields.every(field => attr(field, "select-page") === "current"));
  assert.deepEqual(paragraphs, ["Sheet 1: 1 done", "Sheet 2: 1 done"]);
});

function formattedPage(complex: boolean, instruction: string) {
  const parts = readZipArchiveEntries(fixture(`page-${complex ? "complex" : "simple"}-2`));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replaceAll(" PAGE ", ` ${instruction} `)));
  return createStoredZipArchive(Object.fromEntries(parts));
}

for (const [route, instruction, format, values] of [["file", "roman", "i", ["i", "ii"]], ["command", "ROMAN", "I", ["I", "II"]], ["command", "alphabetic", "a", ["a", "b"]], ["file", "ALPHABETIC", "A", ["A", "B"]]] as const) it(`recalculates explicit body PAGE ${instruction} through ${route}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = formattedPage(true, `PAGE \\* ${instruction}`);
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--convert-to", "odt", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(await readFuseFile(fs, "/source.odt")).fields.map(field => attr(field, "num-format")), [format, format]);
    const rendered = await runSofficeFileCli(["--convert-to", "pdf", "/source.odt"], {filesystem: fs, stdout, stderr});
    assert.equal(rendered.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/source.pdf"));
    assert.equal(pdf.pageCount, 2);
    assert.deepEqual(pdf.extractPages().map(page => page.blocks.flatMap(block => block.lines.map(line => line.text)).filter(Boolean).join("\n")), values.map((value, index) => `Sheet ${index + 1}: ${value} done`));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt", "source.pdf"]);
  } finally {await fs.destroy();}
});

for (const complex of [false, true]) for (const instruction of ["PAGE \\* unknown", "PAGE \\* constructor", "PAGE " + "x".repeat(300)])
it(`keeps opaque body field ${instruction.slice(0, 24)} (${complex})`, async () => {
  const input = formattedPage(complex, instruction), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {fields, paragraphs} = inspect(files.get("/source.odt")!);
  assert.equal(fields.length, 0);
  assert.deepEqual(paragraphs, ["Sheet 1: 99 done", "Sheet 2: 99 done"]);
});
