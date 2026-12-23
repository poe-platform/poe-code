import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/doc.docx", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "/doc.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// Recorded LibreOffice WASM geometry; fixtures retain body, media, theme and default styles only.
for (const kind of ["inline", "block"]) it(`preserves recorded DOCX ${kind} picture flow`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-inline-flow/${kind}.docx`, import.meta.url)));
  const {glyphs, images} = await convert(input);
  assert.equal(images.length, 1);
  const image = images[0]!, before = glyphs[0]!, after = glyphs.find(g => g.unicode === "A")!;
  assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
  assert.equal(glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), "BeforeAfter");
  if (kind === "inline") {
    assert.equal(before.baselineY, after.baselineY);
    assert.ok(Math.abs(before.baselineY - (792 - 96)) < 0.1, `WASM baseline: ${before.baselineY}`);
    assert.ok(Math.abs(image.matrix[5] - before.baselineY) < 0.1);
    assert.ok(Math.abs(image.matrix[4] - 128.7) < 0.3, `WASM image x: ${image.matrix[4]}`);
    assert.ok(after.matrix[4] > image.matrix[4] + 48);
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before  After");
  } else {
    assert.ok(before.baselineY > image.matrix[5] + 24);
    assert.ok(after.baselineY < image.matrix[5]);
  }
});

const drawing = '<w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="609600" cy="304800"/><a:blip r:embed="pic"/></wp:inline></w:drawing></w:r>';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
function document(body: string, width = 612) {
  const encode = (text: string) => new TextEncoder().encode(text);
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="${width * 20}" w:h="15840"/><w:pgMar w:left="1440" w:right="1440" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="pic" Target="media/pic.png"/></Relationships>'),
    "word/media/pic.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
  });
}
for (const shape of ["two", "wrap", "spaces", "adjacent"] as const) it(`keeps DOCX inline picture order and whitespace (${shape})`, async () => {
  const before = shape === "spaces" ? "café  " : shape === "adjacent" ? "Before" : "Before ";
  const after = shape === "spaces" ? "  After" : shape === "adjacent" ? "After" : " After";
  const input = document(`<w:p>${run(before)}${drawing}${shape === "two" ? drawing : ""}${run(after)}</w:p>`, shape === "wrap" ? 210 : 612);
  const {glyphs, images} = await convert(input);
  assert.equal(images.length, shape === "two" ? 2 : 1);
  const text = glyphs.map(g => g.unicode).join("");
  assert.equal(shape === "wrap" ? text.replaceAll(" ", "") : text, shape === "wrap" ? "BeforeAfter" : before + after);
  assert.deepEqual(images[0]!.decodedRgba, Uint8Array.of(255, 0, 0, 255));
  const a = glyphs.find(g => g.unicode === "A")!;
  if (shape === "wrap") {
    assert.ok(glyphs[0]!.baselineY > images[0]!.matrix[5] + 24);
    assert.ok(images[0]!.matrix[5] > a.baselineY);
  } else {
    assert.equal(glyphs[0]!.baselineY, a.baselineY);
    for (const image of images) assert.equal(image.matrix[5], a.baselineY);
    assert.ok(a.matrix[4] >= images.at(-1)!.matrix[4] + 48);
    if (shape === "two") assert.equal(images[1]!.matrix[4], images[0]!.matrix[4] + 48);
  }
});

for (const failure of ["limit", "cancel"] as const) it(`keeps DOCX inline output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(`<w:p>${run("Before ")}${drawing}${run(" After")}</w:p>`);
  const previous = new TextEncoder().encode("previous PDF"), controller = new AbortController();
  await writeFuseFile(fs, "/doc.docx", input);
  await writeFuseFile(fs, "/doc.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {
    filesystem: {...fs, async read(...args) {
      const bytes = await fs.read(...args);
      if (failure === "cancel") controller.abort(new Error("cancel inline image"));
      return bytes;
    }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => error instanceof Error && error.message.toLowerCase().includes(failure));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});
