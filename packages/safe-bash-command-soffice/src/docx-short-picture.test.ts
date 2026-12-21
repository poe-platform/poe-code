import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync, runSofficeCli, runSofficeFileCli, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-short-picture.docx", import.meta.url))));
const encode = (value: string) => new TextEncoder().encode(value);
const pixels = decodePngImage(parts.get("word/media/image.png")!).data;
function fixture(size: number, heights: number[], width = 144, rule = "auto", line = 240) {
  const spacing = '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/>';
  return createStoredZipArchive({...Object.fromEntries(parts),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:pPr>${spacing}</w:pPr><w:r><w:t>Before</w:t></w:r></w:p><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${line}" w:lineRule="${rule}"/></w:pPr>${heights.map(height => `<w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="${width * 12700}" cy="${height * 12700}"/><a:blip r:embed="image"/></wp:inline></w:drawing></w:r>`).join("")}</w:p><w:p><w:pPr>${spacing}</w:pPr><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)
  });
}
const close = (actual: number, expected: number, label: string) => assert.ok(Math.abs(actual - expected) <= 0.1, `${label}: ${actual} vs ${expected}`);
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
  const files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    let stderr = "";
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0);
  } finally {await fs.destroy();}
}

// Recorded actual @matbee/libreoffice-converter 2.7.2 WASM,
// LibreOfficeDev 24.8.8.0.0: Arial 8/12/24, picture heights 2/6/12/18/36pt.
// The picture tops already agree to one twip; only following text needs the floor.
for (const route of ["command", "sync"] as const) for (const [size, before, top, after] of [
  [8, 79.5, 81.15, [97.9, 97.9, 100.7, 106.7, 124.7]],
  [12, 83.25, 85.75, [110.85, 110.85, 110.85, 115.05, 133.05]],
  [24, 94.55, 99.55, [149.75, 149.75, 149.75, 149.75, 158.15]]
] as const) for (const [index, height] of [2, 6, 12, 18, 36].entries())
it(`reserves the effective font line after a ${height}pt picture at Arial ${size} (${route})`, async () => {
  const page = await convert(fixture(size, [height]), route), {images, glyphs} = page.evaluateDisplayList();
  assert.equal(images.length, 1);
  assert.deepEqual(images[0]!.matrix.slice(0, 5), [144, 0, 0, height, 72]);
  assert.deepEqual(images[0]!.decodedRgba, pixels);
  close(page.height - images[0]!.matrix[5] - height, top, "picture top");
  assert.equal(glyphs.map(g => g.unicode).join(""), "BeforeAfter");
  close(page.height - glyphs[0]!.baselineY, before, "Before baseline");
  close(page.height - glyphs[6]!.baselineY, after[index]!, "After baseline");
});

for (const route of ["command", "sync"] as const) for (const width of [144, 300])
it(`reserves one font line per row of unequal short pictures at width ${width} (${route})`, async () => {
  const page = await convert(fixture(24, [2, 6, 12], width), route), {images, glyphs} = page.evaluateDisplayList();
  assert.equal(images.length, 3);
  for (const [index, image] of images.entries()) {
    const height = [2, 6, 12][index]!;
    assert.deepEqual(image.matrix.slice(0, 5), [width, 0, 0, height, 72 + (width === 144 ? index * width : 0)]);
    assert.deepEqual(image.decodedRgba, pixels);
    close(page.height - image.matrix[5] - height, 99.6 + (width === 144 ? 12 - height : index * 27.6), "picture top");
  }
  close(page.height - glyphs[6]!.baselineY, width === 144 ? 149.75 : 204.95, "After baseline");
});

for (const route of ["async", "file"] as const)
it(`uses the same short-picture font floor through ${route}`, async () => {
  const page = await convert(fixture(12, [2]), route);
  close(page.height - page.evaluateDisplayList().glyphs[6]!.baselineY, 110.85, "After baseline");
});

// These spacing controls isolate the advance from the existing picture ascent:
// fixed spacing overrides the font, minimum spacing retains its authored ascent,
// and proportional leading remains below the picture.
for (const [rule, line, advance, ascent] of [
  ["exact", 120, 6, 4.8], ["atLeast", 120, 13.8, 6],
  ["atLeast", 400, 20, 20], ["auto", 360, 20.7, 2], ["auto", 480, 27.6, 2]
] as const) it(`keeps the short-picture font floor subordinate to ${rule} ${line} spacing`, async () => {
  const page = await convert(fixture(12, [2, 2], 300, rule, line), "command"), {images, glyphs} = page.evaluateDisplayList();
  assert.equal(images.length, 2);
  for (const [index, image] of images.entries()) {
    close(page.height - image.matrix[5] - 2, 85.8 + ascent - 2 + index * advance, "picture top");
    assert.deepEqual(image.decodedRgba, pixels);
  }
  close(page.height - glyphs[6]!.baselineY, 97.05 + 2 * advance, "After baseline");
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves short-picture source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture(24, [2, 6, 12], 300), previous = encode("existing output");
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    await writeFuseFile(fs, "/doc.pdf", previous);
    const reason = new Error("cancel short-picture export");
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {
      filesystem: {...fs, async publish(...args) {controller.abort(reason); return fs.publish!(...args);}}, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  } finally {await fs.destroy();}
});

for (const convert of [runSofficeCli, runSofficeCliSync])
it(`reserves the short-picture font floor before a page break (${convert.name})`, async () => {
  const entries = readZipArchiveEntries(fixture(12, [2]));
  const xml = new TextDecoder().decode(entries.get("word/document.xml"));
  entries.set("word/document.xml", encode(xml.replace("</w:body>", '<w:sectPr><w:pgSz w:w="12240" w:h="3800"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body>')));
  const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/doc.docx", input]]);
  const result = await convert(["--convert-to", "pdf", "/doc.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/doc.pdf")!);
  assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 0, "the font line does not fit below Before");
  assert.equal(pdf.getPage(1).evaluateDisplayList().images.length, 1);
  assert.deepEqual(files.get("/doc.docx"), input);
});
