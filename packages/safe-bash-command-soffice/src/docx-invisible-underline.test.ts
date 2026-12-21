import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

import { RetainedOfficeBlocks } from "./retained-office-blocks.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";

function document(family: string, size: number, prefix: string, split = false) {
  const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
  const paragraph = (text: string) => `<w:p><w:pPr><w:pStyle w:val="Base"/></w:pPr>${split ? [...text].map(run).join("") : run(text)}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${[prefix + "Beta", "Reset", prefix + "Beta"].map(paragraph).join("")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1080" w:right="1080" w:top="1080" w:bottom="1080"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:lineRule="auto" w:line="240" w:before="0" w:after="0"/></w:pPr><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:color w:val="3466A3"/><w:sz w:val="${size * 2}"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`)
  });
}

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync" = "command") {
  const fs = createMemoryFuseFileSystem(), original = input.slice();
  const files = new Map([["/input.docx", input]]), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  await writeFuseFile(fs, "/input.docx", input);
  let stderr = "";
  const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

// Recorded Matbee LibreOffice 2.7.2 PDF strokes for Beta / Reset / Beta.
// WJ and ZWSP retain a zero-width Writer portion; common underline spans round
// independently of the text origin. No synthetic blank glyphs are authored.
const reference = [
  ["Arial", 12, 78.7, 78.7, 85.4, 1.3, 0.6],
  ["Times New Roman", 12, 76, 76, 80.7, 1.4, 0.7],
  ["Courier New", 12, 82.9, 82.8, 90.1, 1.9, 0.8],
  ["Arial", 24, 103.4, 103.3, 116.7, 2.6, 1.3],
  ["Times New Roman", 24, 98, 98, 107.4, 2.7, 1.3],
  ["Courier New", 24, 111.7, 111.6, 126.1, 3.7, 1.7]
] as const;
for (const route of ["command", "sync"] as const)
for (const [family, size, plainEnd, commonEnd, resetEnd, offset, thickness] of reference)
for (const prefix of ["", "\u2060", "\u200b"])
it(`matches recorded ${family} ${size}pt underline bounds with ${JSON.stringify(prefix)} (${route})`, async () => {
  const actual = await convert(document(family, size, prefix), route);
  const plain = prefix ? await convert(document(family, size, ""), route) : actual;
  assert.deepEqual(actual.glyphs, plain.glyphs, "visible glyphs, positions, fonts, sizes and colors stay unchanged");
  assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "BetaResetBeta");
  assert.equal(actual.paths.length, 3);
  for (const [index, path] of actual.paths.entries()) {
    const [start, end] = path.segments;
    assert.ok(start?.kind === "move" && end?.kind === "line");
    assert.ok(Math.abs(start.x - (index === 1 || !prefix ? 54.1 : 54)) < 1e-9, `origin ${start.x}`);
    assert.ok(Math.abs(end.x - (index === 1 ? resetEnd : prefix ? commonEnd : plainEnd)) < 1e-9, `end ${end.x}`);
    const glyph = actual.glyphs[index === 0 ? 0 : index === 1 ? 4 : 9]!;
    assert.ok(Math.abs(start.y - (glyph.baselineY - offset)) < 1e-9);
    assert.equal(end.y, start.y);
    assert.equal(path.strokeWidth, thickness);
    assert.deepEqual(Object.values(path.strokeColor!).map(value => Math.round(value * 255)), [52, 102, 163]);
  }
});

for (const route of ["sync", "async", "file"] as const)
it(`preserves common underline geometry through ${route} and equivalent XML splits`, async () => {
  for (const prefix of ["\u2060", "\u200b"]) {
    const actual = await convert(document("Arial", 12, prefix, true), route);
    const command = await convert(document("Arial", 12, prefix), route);
    assert.deepEqual(actual.paths, command.paths);
    assert.deepEqual(actual.glyphs, command.glyphs);
    const start = actual.paths[0]!.segments[0]!;
    assert.ok(start.kind === "move");
    assert.equal(start.x, 54);
  }
});

it("keeps control portions across UTF-8 storage chunks and editable export", async t => {
  const stream = RetainedOfficeBlocks.prototype.streamBlock;
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function* (this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.apply(this, args)) for (const byte of bytes) yield Uint8Array.of(byte);
  });
  for (const prefix of ["\u2060", "\u200b"]) {
    const input = document("Arial", 12, prefix, true), actual = await convert(input);
    const start = actual.paths[0]!.segments[0]!;
    assert.ok(start.kind === "move");
    assert.equal(start.x, 54);
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "BetaResetBeta");
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const xml = new TextDecoder().decode(readZipArchiveEntries(files.get("/input.odt")!).get("content.xml"));
    assert.equal(xml.split(prefix).length - 1, 2, "editable export retains both original controls");
    assert.deepEqual(files.get("/input.docx"), input);
  }
});

for (const failure of ["none", "cancel scan", "output limit"] as const)
it(`keeps control underline storage bounded and output atomic on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document("Arial", 12, "\u2060"), saved = new TextEncoder().encode("existing PDF");
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write, stream = RetainedOfficeBlocks.prototype.streamBlock;
  let reads = 0, scanned = false;
  t.mock.method(PagedStorage.prototype, "read", async function (this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); reads++; return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function (this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); return write.call(this, position, bytes);
  });
  t.mock.method(RetainedOfficeBlocks.prototype, "streamBlock", async function* (this: RetainedOfficeBlocks, ...args: Parameters<typeof stream>) {
    for await (const bytes of stream.apply(this, args)) {
      if (new TextDecoder().decode(bytes).includes("\u2060")) {scanned = true; if (failure === "cancel scan") controller.abort();}
      yield bytes;
    }
  });
  const scratch = new Set<unknown>(), create = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await create(...args); scratch.add(entry.fh); return entry;};
  fs.release = async (...args) => {scratch.delete(args[1]); return release(...args);};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "cancel scan") await assert.rejects(operation, {name: "AbortError"});
    else if (failure === "output limit") await assert.rejects(operation, {message: "Output byte limit exceeded"});
    else assert.equal((await operation).exitCode, 0);
    assert.ok(reads > 0);
    if (failure !== "output limit") assert.ok(scanned);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
