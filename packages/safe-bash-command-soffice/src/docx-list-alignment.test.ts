import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { OfficeXml } from "./retained-office-xml.js";

const encode = (text: string) => new TextEncoder().encode(text);
const routes = ["sync", "async", "file", "command"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const read = fs.read.bind(fs), write = fs.write!.bind(fs);
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
    fs.write = async (...args) => { assert.ok(args[3].length <= 16384, "bounded backing writes"); return write(...args); };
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

// Recorded LibreOffice WASM 24.8.8.0.0 (converter 2.7.2) coordinates.
// The authored space participates in label alignment; paragraph jc is separate.
for (const route of routes) for (const [alignment, markerX, bodyX] of [
  ["left", [108.1, 108.1, 108.1], [120.35, 126.45, 126.45]],
  ["start", [108.1, 108.1, 108.1], [120.35, 126.45, 126.45]],
  ["center", [102, 98.95, 98.95], [114.25, 117.3, 117.3]],
  ["right", [95.85, 89.75, 89.75], [108.1, 108.1, 108.1]],
  ["end", [95.85, 89.75, 89.75], [108.1, 108.1, 108.1]]
] as const) it(`aligns DOCX labels ${alignment} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-alignment/list-align-reduced-${alignment}.docx`, import.meta.url)));
  const pdf = await convert(input, route), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], [612, 792]);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 3);
  for (const [index, line] of lines.entries()) {
    assert.equal(line.map(g => g.unicode).join(""), `${index + 9}. Item ${index + 1}`);
    assert.ok(line.every(g => g.fontSize === 11));
    const marker = line[0]!, body = line.find(g => g.unicode === "I")!;
    assert.ok(Math.abs(marker.matrix[4] - markerX[index]!) < 0.16, `marker ${marker.matrix[4]} != ${markerX[index]}`);
    assert.ok(Math.abs(body.matrix[4] - bodyX[index]!) < 0.16, `body ${body.matrix[4]} != ${bodyX[index]}`);
    assert.ok(Math.abs(marker.baselineY - (709.7 - 24.5 * index)) < 0.01);
  }
});

function document(alignment = "right", suffix = "space", override = false) {
  const namespace = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const level = (align: string) => `<w:lvl w:ilvl="0"><w:start w:val="9"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/><w:lvlJc w:val="${align}"/><w:suff w:val="${suffix}"/><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:sz w:val="28"/></w:rPr></w:lvl>`;
  const paragraph = `<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr><w:jc w:val="left"/><w:ind w:left="720" w:hanging="360"/></w:pPr><w:r><w:t>Body words wrap onto another line and END</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${namespace}><w:body>${paragraph.repeat(3)}<w:sectPr><w:pgSz w:w="5760" w:h="15840"/><w:pgMar w:top="1440" w:left="1440" w:right="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering ${namespace}><w:abstractNum w:abstractNumId="1">${level(override ? "left" : alignment)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${override ? `<w:lvlOverride w:ilvl="0">${level(alignment)}</w:lvlOverride>` : ""}</w:num></w:numbering>`)
  });
}

for (const route of routes) for (const alignment of ["center", "right"]) for (const suffix of ["space", "nothing", "tab"]) it(`uses effective ${alignment} override and font metrics with ${suffix}, preserving wrapped indents (${route})`, async () => {
  const pdf = await convert(document(alignment, suffix, true), route), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(pdf.pageCount, 1);
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.ok(lines.length > 3);
  const markers = lines.filter(line => line.some(g => g.unicode === "."));
  assert.equal(markers.length, 3);
  for (const [index, line] of markers.entries()) {
    const width = (index === 0 ? 2 : 3) * 8.4 + (suffix === "space" ? 8.4 : 0);
    const expected = 90.1 - width / (alignment === "center" ? 2 : 1);
    assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.01, `${line[0]!.matrix[4]} != ${expected}`);
    const body = line.find(g => g.unicode === "B")!;
    assert.ok(Math.abs(body.matrix[4] - (suffix === "tab" ? 108.1 : expected + width)) < 0.01);
    assert.equal(line[0]!.fontSize, 14);
    assert.equal(body.fontSize, 11);
  }
  for (const line of lines) if (!line.some(g => g.unicode === ".")) assert.equal(line[0]!.matrix[4], 108.1);
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), [9, 10, 11].map(n => `${n}.BodywordswrapontoanotherlineandEND`).join(""));
});

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`preserves aligned-list source and existing PDF on ${failure}`, async t => {
  const input = document(), previous = encode("saved PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error("cancel numbering alignment");
  let cancelled = false;
  if (failure === "cancel") {
    const attribute = OfficeXml.prototype.attribute;
    t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
      const result = await attribute.apply(this, args);
      if (await this.name(args[0].name) === "lvlJc") { cancelled = true; controller.abort(reason); }
      return result;
    });
  }
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    if (failure === "cancel") assert.equal(cancelled, true);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});
