import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-numbering-kerning/metrics.json" with {type: "json"};

const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384); return write(...args); };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    fs.read = read; fs.write = write;
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["doc.docx", "doc.pdf"] : ["doc.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!);
  } finally { await fs.destroy(); }
}

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No reference runtime in tests.
for (const route of routes) for (const sample of reference)
if (route === "command" || route === "sync" || sample.name.startsWith(route === "file" ? "label-kerning-next-arial-" : "label-kerning-next-times-"))
it(`preserves numbering pair kerning: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-numbering-kerning/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected.text);
    assert.equal(glyph.fontName.split("+").at(-1), expected.font.split("+").at(-1));
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 0.2, `${index} ${glyph.unicode}: x=${glyph.matrix[4]}, expected ${expected.x}`);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.15);
  }
});

for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps kerned labels bounded and output atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-numbering-kerning/label-kerning-next-arial-24.docx", import.meta.url)));
  const saved = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    if (failure === "storage failure" || failure === "cancel conversion") {
      const write = PagedStorage.prototype.write; let writes = 0;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (++writes === 8) {
          if (failure === "storage failure") throw stopped;
          controller.abort(stopped);
        }
        return write.call(this, position, bytes);
      });
    }
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const args = ["--convert-to", "pdf", "/doc.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "storage failure") assert.equal((await operation()).exitCode, 1);
    else await assert.rejects(operation, error => failure.endsWith("limit") ? error instanceof Error && error.message.toLowerCase().includes("limit") : error === stopped);
    assert.equal(closed, created);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function numbered(properties: string, inherited = "", suffix = "nothing", size = 24, family = "Arial", body = "a", width = 612, alignment = "left", override = "") {
  const level = (properties: string) => `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="AVT"/><w:suff w:val="${suffix}"/><w:lvlJc w:val="${alignment}"/><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr></w:lvl>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:kern w:val="24"/></w:rPr><w:t>${body}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${width * 20}" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/numbering.xml": `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${level(properties)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override ? `<w:lvlOverride w:ilvl="0">${level(override)}</w:lvlOverride>` : ""}</w:num></w:numbering>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:rPr>${inherited}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}
const enabled = '<w:kern w:val="24"/>', disabled = '<w:kern w:val="0"/>';
for (const route of ["sync", "file"] as const)
for (const [family, pair] of [["Arial", -1.78125], ["Times New Roman", -3.09375], ["Courier New", 0]] as const)
for (const size of [12, 24]) it(`uses the label face and size without kerning into the body: ${family} ${size} (${route})`, async () => {
  const layouts = [];
  for (const property of [disabled, enabled]) {
    const pdf = await convert(numbered(property, "", "nothing", size, family), route);
    layouts.push(pdf.getPage(0).evaluateDisplayList().glyphs);
  }
  const [off, on] = layouts;
  assert.equal(on!.map(g => g.unicode).join(""), "AVTa");
  assert.ok(Math.abs(on![1]!.matrix[4] - off![1]!.matrix[4] - pair * size / 24) < 0.03);
  // T/a would kern across the boundary. Allow one 1/20pt paint step
  // between the enabled and disabled glyph-quantization paths.
  assert.ok(Math.abs((on![3]!.matrix[4] - on![2]!.matrix[4]) - (off![3]!.matrix[4] - off![2]!.matrix[4])) <= 0.05);
  assert.ok(on!.slice(0, 3).every(g => g.fontSize === size));
});
for (const route of ["sync", "file"] as const)
for (const suffix of ["space", "tab", "nothing"])
for (const alignment of ["left", "center", "right"]) it(`inherits, overrides and resets label kerning: ${suffix} ${alignment} (${route})`, async () => {
  const layouts = [];
  for (const [direct, inherited, override] of [[enabled, "", ""], ["", enabled, ""], [disabled, enabled, ""], [enabled, "", disabled], [disabled, "", ""]]) {
    const pdf = await convert(numbered(direct!, inherited, suffix, 24, "Arial", "a word word word word", 280, alignment, override), route);
    layouts.push(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY]));
  }
  assert.deepEqual(layouts[1], layouts[0]);
  assert.deepEqual(layouts[2], layouts[4]);
  assert.deepEqual(layouts[3], layouts[4]);
  assert.notDeepEqual(layouts[0], layouts[4]);
  assert.ok(new Set(layouts[0]!.map(g => g[2])).size > 1);
});
