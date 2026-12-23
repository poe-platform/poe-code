import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

// Recorded lossless LibreOffice WASM 2.7.2 / LO 24.8.8.0.0 RGB bars.
// The original 80x40 picture has 2400 opaque and 800 transparent pixels.
const colors = {
  plain: [[32, 64, 96], [64, 96, 128], [96, 128, 160], [128, 160, 192], [160, 192, 224], [192, 64, 32], [128, 128, 128], [0, 255, 0]],
  up: [[8, 48, 88], [48, 88, 128], [88, 128, 168], [128, 168, 208], [168, 208, 248], [208, 48, 8], [128, 128, 128], [0, 255, 0]],
  down: [[51, 77, 102], [77, 102, 128], [102, 128, 154], [128, 154, 179], [154, 179, 205], [179, 77, 51], [128, 128, 128], [25, 230, 25]]
};
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function document(story: string, contrast?: number, repeated = false) {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-contrast/${story}.docx`, import.meta.url))));
  const path = story === "body" ? "word/document.xml" : `word/audit-${story}.xml`;
  let xml = decode(parts.get(path));
  assert.ok(xml.includes('<a:lum contrast="20000"/>'));
  xml = xml.replace('<a:lum contrast="20000"/>', contrast === undefined ? "" : `<a:lum contrast="${contrast}"/>`);
  if (repeated) {
    const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
    xml = xml.replace(drawing, drawing + drawing.replace('contrast="20000"', 'contrast="-20000"'));
  }
  parts.set(path, encode(xml));
  return createStoredZipArchive(Object.fromEntries(parts));
}
async function convert(input: Uint8Array, invalid = false) {
  const backing = createMemoryFuseFileSystem(), handles = new Set<unknown>(), previous = encode("previous PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.pdf", previous);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "--outdir", "/", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, invalid ? 1 : 0, stderr);
    if (invalid) assert.ok(stderr.includes("Invalid DOCX picture contrast"), stderr);
    else assert.equal(stderr, "");
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = await readFuseFile(backing, "/input.pdf");
    if (invalid) {assert.deepEqual(output, previous); return;}
    return PdfDocument.load(output);
  } finally {await backing.destroy();}
}
for (const story of ["body", "header", "footer"])
it(`applies signed DOCX picture contrast without changing alpha or layout (${story})`, async () => {
  const plain = document(story), baseline = (await convert(plain))!;
  const source = decodePng(readZipArchiveEntries(plain).get("word/media/image1.png")!).data;
  assert.equal(baseline.pageCount, 2);
  for (const [mode, contrast] of [["plain", undefined], ["up", 20000], ["down", -20000]] as const) {
    const pdf = contrast === undefined ? baseline : (await convert(document(story, contrast)))!;
    assert.equal(pdf.pageCount, baseline.pageCount);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList(), original = baseline.getPage(page).evaluateDisplayList();
      assert.deepEqual(display.glyphs, original.glyphs, "unchanged text and layout");
      assert.equal(display.images.length, story === "body" && page === 1 ? 0 : 1);
      for (const [index, image] of display.images.entries()) {
        assert.deepEqual([image.width, image.height], [80, 40]);
        assert.deepEqual(image.matrix, original.images[index]!.matrix);
        assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
        const pixels = image.decodedRgba!;
        assert.equal(pixels.length, source.length);
        for (let at = 0; at < pixels.length; at += 4) {
          assert.equal(pixels[at + 3], source[at + 3], "unchanged alpha");
          const bar = Math.floor(at / 4 % 80 / 10);
          assert.deepEqual([...pixels.subarray(at, at + 3)], colors[mode][bar], `${story} ${mode}, pixel ${at / 4}`);
        }
        assert.equal(pixels.filter((value, index) => index % 4 === 3 && value === 0).length, 800);
      }
    }
  }
});

it("keeps opposite contrasts on header pictures sharing the same bitmap", async () => {
  const pdf = (await convert(document("header", 20000, true)))!;
  for (let page = 0; page < pdf.pageCount; page++) {
    const images = pdf.getPage(page).evaluateDisplayList().images;
    assert.equal(images.length, 2);
    for (const [index, image] of images.entries())
      assert.deepEqual([...image.decodedRgba!.subarray(0, 3)], colors[index ? "down" : "up"][0]);
  }
});

for (const [story, invalid] of [["body", -100001], ["header", 100001], ["footer", NaN]] as const)
it(`rejects invalid ${story} contrast without replacing existing output`, async () => {
  await convert(document(story, invalid), true);
});
