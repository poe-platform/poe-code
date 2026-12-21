import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { OfficeXml, type OfficeElement } from "./retained-office-xml.js";
import samples from "./fixtures/docx-long-style-label/metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const font = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  const read = fs.read.bind(fs), write = fs.write!.bind(fs);
  fs.read = async (...args) => {assert.ok(args[3] <= 16384); return read(...args);};
  fs.write = async (...args) => {assert.ok(args[3].length <= 16384); return write(...args);};
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const retained = route === "command" || route === "file";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  } finally {await fs.destroy();}
}

// Exact inputs and compact measurements from Matbee LibreOffice WASM 2.7.2.
// Pinned explanatory source: core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1,
// StyleSheetTable.cxx lcl_sprm/lcl_entry import the UI name separately from the ID.
for (const route of ["command", "file", "async", "sync"] as const)
for (const sample of samples)
it(`accepts recorded display label ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-long-style-label/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], sample.page);
  assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of glyphs.entries()) {
    assert.equal(glyph.fontName, "LiberationSans");
    assert.equal(glyph.fontSize, 12);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.21, `${glyph.unicode} x`);
    assert.ok(Math.abs(page.height - glyph.baselineY - sample.y[index]!) < 0.21, `${glyph.unicode} y`);
  }
});

function fixture(label: string, kind: "footnote" | "endnote" = "footnote", direct = "", id = "Child", family = "Courier New") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr>${font("Arial")}<w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="${id}"><w:name w:val="${label}"/><w:rPr>${font(family)}</w:rPr></w:style></w:styles>`,
    [`word/${kind}s.xml`]: `<w:${kind}s ${ns}><w:${kind} w:id="1"><w:p><w:r><w:rPr>${direct}</w:rPr><w:${kind}Ref/></w:r><w:r><w:t>NOTE</w:t></w:r></w:p></w:${kind}></w:${kind}s>`
  }).map(([name, value]) => [name, encode(value)])));
}

for (const kind of ["footnote", "endnote"] as const)
it(`compares decoded ${kind} labels without truncation or a raw-byte limit`, async t => {
  const builtin = `${kind} reference`, title = kind === "footnote" ? "Footnote Reference" : "Endnote Reference";
  for (const [name, label, expected, anchor = expected] of [
    ["literal", builtin, "LiberationMono"],
    ["title case", title, "LiberationMono"],
    ["decimal entities", [...builtin].map(c => `&#000${c.charCodeAt(0)};`).join(""), "LiberationMono"],
    ["encoded uppercase anchor", [...builtin.toUpperCase()].map(c => `&#000${c.charCodeAt(0)};`).join(""), "LiberationSans", "LiberationMono"],
    ["hex entities", [...title].map(c => `&#x000${c.charCodeAt(0).toString(16)};`).join(""), "LiberationMono"],
    ["encoded prefix with long suffix", [...builtin].map(c => `&#${c.charCodeAt(0)};`).join("") + "L".repeat(200), "LiberationSans"],
    ["streamed UTF-8", "é".repeat(8193), "LiberationSans"],
    ["streamed built-in entity", "&#" + "0".repeat(16384) + (kind === "footnote" ? "102;ootnote reference" : "101;ndnote reference"), "LiberationMono"],
    ["streamed entity", "&#" + "0".repeat(16384) + "102;ootnote referenceX", "LiberationSans"],
    ["whitespace", " ", "LiberationSans"],
    ["nonempty Unicode", "名字", "LiberationSans"]
  ]) await t.test(name!, async () => {
    const pdf = await convert(fixture(label!, kind), "command"), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.at(-5)!.fontName, expected);
    assert.equal(glyphs[4]!.fontName, anchor);
    assert.ok(glyphs.slice(-4).every(g => g.fontName === "LiberationSans"));
  });
});

for (const [label, direct, expected] of [
  ["L".repeat(200), '<w:rStyle w:val="Child"/>', "LiberationMono"],
  ["é".repeat(65), '<w:rStyle w:val="Child"/>' + font("Times New Roman"), "LiberationSerif"],
  ["&#102;ootnote reference", font("Times New Roman"), "LiberationSerif"]
]) it(`preserves style selection and direct font override for ${label!.slice(0, 20)}`, async () => {
  const glyphs = (await convert(fixture(label!, "footnote", direct), "command")).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.at(-5)!.fontName, expected);
});

for (const failure of ["input limit", "output limit", "cancel", "cancel label", "long styleId", "long font"] as const)
it(`keeps long-label conversion atomic on ${failure}`, async t => {
  const input = fixture("L".repeat(200), "footnote", '<w:rStyle w:val="Child"/>', failure === "long styleId" ? "I".repeat(129) : "Child", failure === "long font" ? "F".repeat(129) : "Courier New");
  const previous = encode("saved PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  if (failure === "cancel") controller.abort();
  let cancelledAtLabel = false;
  if (failure === "cancel label") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function(this: OfficeXml, element: OfficeElement, name: string) {
      const range = await attribute.call(this, element, name);
      if (name === "val" && await this.name(element.name) === "name") {cancelledAtLabel = true; controller.abort();}
      return range;
    });
  }
  let stderr = "";
  try {
    const result = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    if (failure.startsWith("long")) {
      assert.equal((await result).exitCode, 1);
      assert.ok(stderr.includes("Unsupported DOCX run font attribute"), stderr);
    } else await assert.rejects(async () => result, failure.startsWith("cancel") ? {name: "AbortError"} : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    if (failure === "cancel label") assert.ok(cancelledAtLabel);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const) it(`preserves long style names in editable Word XML (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-long-style-label/ascii200.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  const args = ["--convert-to", "docx", "--outdir", "/output", "/input.docx"];
  await writeFuseFile(fs, "/input.docx", input);
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const output = route === "sync" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
    assert.deepEqual(readZipArchiveEntries(output), readZipArchiveEntries(input));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(files.get("/input.docx"), input);
  } finally {await fs.destroy();}
});
