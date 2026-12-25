import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-numbering-imprint/metrics.json" with {type: "json"};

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

// Recorded LibreOffice WASM 2.7.2, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
for (const route of routes) for (const sample of reference)
it(`retains engraved numbering ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-numbering-imprint/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), display = page.evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.actualText !== "" && g.unicode.trim());
  assert.equal(glyphs.length, sample.glyphs.length);
  assert.equal(display.paths.length, 0);
  for (const [i, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[i]!;
    assert.equal(glyph.unicode, expected.char);
    assert.equal(glyph.fontSize, expected.size);
    assert.equal(glyph.fontName.replaceAll("-", ""), expected.font.replaceAll("-", ""));
    assert.ok(Math.abs(glyph.matrix[4] - expected.origin[0]!) < 0.25);
    assert.ok(Math.abs(page.height - glyph.matrix[5] - expected.origin[1]!) < 0.15);
  }
  checkRelief(pdf, sample.engraved ? glyphs.filter(g => g.fontSize === 18).length : 0);
});

function checkRelief(pdf: PdfDocument, count: number, relief = 0.752941) {
  const display = pdf.getPage(0).evaluateDisplayList();
  const shadows = display.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
  assert.equal(display.paths.length, 0);
  assert.equal(shadows.length, count);
  for (const shadow of shadows) {
    const path = {segments: shadow.outline!.segments, fillColor: shadow.color};
    assert.deepEqual(Object.values(path.fillColor!).map(c => Math.round(c * 255)), [relief, relief, relief].map(c => Math.round(c * 255)));
    assert.ok(display.glyphs.filter(g => g.actualText !== "").some(g => {
      const foreground = g.outline?.segments[0], relief = path.segments[0];
      return foreground && relief && "x" in foreground && "x" in relief
        && Math.abs(relief.x - foreground.x + 0.3) < 0.002 && Math.abs(relief.y - foreground.y - 0.3) < 0.002;
    }), "engraved outline offset is -0.3pt in both authored coordinates");
  }
}

for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage failure", "cancel conversion", "cancel publication"] as const)
it(`keeps engraved labels bounded and output atomic on ${failure} (${route})`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-numbering-imprint/label-effects-next-imprint-1-space.docx", import.meta.url)));
  const saved = new TextEncoder().encode("existing PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error(failure), scratch = new Set<unknown>();
  let created = 0, closed = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    if (failure === "storage failure" || failure === "cancel conversion") {
      const write = PagedStorage.prototype.write;
      t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
        assert.ok(bytes.length <= 16384);
        if (new TextDecoder().decode(bytes).includes("/Artifact")) {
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
  const level = (properties: string) => `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:suff w:val="${suffix}"/><w:lvlJc w:val="${alignment}"/><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="${size * 2}"/>${properties}</w:rPr></w:lvl>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:pPr><w:pStyle w:val="Child"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:rPr><w:imprint w:val="0"/></w:rPr><w:t>${body}</w:t></w:r></w:p><w:p><w:r><w:t>Adjacent</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="${width * 20}" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`,
    "word/numbering.xml": `<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="1">${level(properties)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override ? `<w:lvlOverride w:ilvl="0">${level(override)}</w:lvlOverride>` : ""}</w:num></w:numbering>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="numbering" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="48"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:rPr>${inherited}</w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}

const enabled = '<w:imprint/>', disabled = '<w:imprint w:val="0"/>';
for (const route of ["sync", "command"] as const) for (const suffix of ["space", "tab", "nothing"])
it(`inherits and resets engraving without changing wrapped body geometry: ${suffix} (${route})`, async () => {
  const outputs = [];
  for (const [direct, inherited, override] of [[enabled, "", ""], ["", enabled, ""], [disabled, enabled, ""], [enabled, "", disabled], [disabled, "", ""], ["", "", ""], ['<w:imprint w:val="false"/>', enabled, ""], ['<w:imprint w:val="off"/>', enabled, ""]]) {
    outputs.push(await convert(numbered(direct!, inherited, suffix, 24, "Arial", "a word word word word", 280, "left", override), route));
  }
  const displays = outputs.map(pdf => pdf.getPage(0).evaluateDisplayList());
  const authored = displays.map(display => display.glyphs.filter(g => g.actualText !== ""));
  for (const [i, pdf] of outputs.entries()) {
    checkRelief(pdf, i < 2 ? 2 : 0, 0);
    assert.equal(pdf.extractText(), outputs[0]!.extractText());
    assert.deepEqual(authored[i]!.map(g => [g.unicode, g.matrix, g.fontSize]), authored[0]!.map(g => [g.unicode, g.matrix, g.fontSize]));
    assert.ok(authored[i]!.slice(2).every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
  }
  assert.ok(new Set(displays[0]!.glyphs.map(g => g.baselineY)).size > 2);
});
for (const route of ["sync", "file"] as const)
for (const [family, size, color] of [["Arial", 18, "006699"], ["Times New Roman", 12, "000000"], ["Courier New", 24, "FFFFFF"]] as const)
it(`uses engraved label face, size and contrast: ${family} ${size} ${color} (${route})`, async () => {
  const pdf = await convert(numbered(`${enabled}<w:color w:val="${color}"/>`, "", "space", size, family), route);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.paths.length, 0);
  const authored = display.glyphs.filter(g => g.actualText !== "");
  const shadows = display.glyphs.filter(g => g.actualText === "" && g.unicode.trim());
  assert.equal(shadows.length, 2);
  const expected = color === "006699" ? {r: 0, g: 0.4, b: 0.6} : {r: 1, g: 1, b: 1};
  assert.deepEqual(authored[0]!.color, expected);
  assert.equal(authored[0]!.fontSize, size);
  assert.deepEqual(Object.values(shadows[0]!.color).map(c => Math.round(c * 255)), color !== "006699" ? [0, 0, 0] : [192, 192, 192]);
});

it("keeps retained engraving storage bounded", async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 16384); return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  checkRelief(await convert(numbered(enabled), "command"), 2, 0);
});
for (const route of ["sync", "async"] as const) it(`keeps original unstyled text (${route})`, async () => {
  const outputs = [];
  for (const properties of [enabled, disabled]) {
    const files = new Map([["/doc.docx", numbered(properties)]]), args = ["--convert-to", "txt", "/doc.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    outputs.push(files.get("/doc.txt"));
  }
  assert.deepEqual(outputs[0], outputs[1]);
});
