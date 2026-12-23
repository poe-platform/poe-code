import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

// Recorded lossless @matbee/libreoffice-converter 2.7.2 / LO 24.8.8.0.0:
// red/green/blue/yellow each occupy 600 opaque pixels; the hole has 800 pixels.
// Fixtures retain authored content and bitmap; unused styles/parts are removed.
const cases = [
  {threshold: 0, black: [], count: 0},
  {threshold: 25000, black: ["0,0,255"], count: 600},
  {threshold: 50000, black: ["255,0,0", "0,0,255"], count: 1200},
  {threshold: 75000, black: ["255,0,0", "0,255,0", "0,0,255"], count: 1800},
  {threshold: 100000, black: ["255,0,0", "0,255,0", "0,0,255", "255,255,0"], count: 2400}
];
const encode = (text: string) => new TextEncoder().encode(text);
function document(story: string, threshold?: number) {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-image-threshold/${story}.docx`, import.meta.url))));
  const path = story === "body" ? "word/document.xml" : `word/audit-${story}.xml`;
  const xml = new TextDecoder().decode(entries.get(path));
  assert.ok(xml.includes('<a:biLevel thresh="50000"/>'));
  entries.set(path, encode(xml.replace('<a:biLevel thresh="50000"/>', threshold === undefined ? "" : `<a:biLevel thresh="${threshold}"/>`)));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array) {
  const backing = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "--outdir", "/", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(backing, "/input.pdf"));
  } finally {await backing.destroy();}
}
for (const story of ["body", "header", "footer"])
it(`applies authored DOCX bilevel thresholds without changing alpha or layout (${story})`, async () => {
  const plain = document(story), baseline = await convert(plain);
  const source = decodePngImage(readZipArchiveEntries(plain).get("word/media/image1.png")!).data;
  assert.equal(baseline.pageCount, 2);
  for (const expected of cases) {
    const pdf = await convert(document(story, expected.threshold));
    assert.equal(pdf.pageCount, baseline.pageCount);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList(), original = baseline.getPage(page).evaluateDisplayList();
      assert.deepEqual(display.glyphs, original.glyphs, "unchanged text and layout");
      assert.equal(display.images.length, story === "body" && page === 1 ? 0 : 1);
      assert.equal(display.images.length, original.images.length);
      for (const [index, image] of display.images.entries()) {
        assert.deepEqual([image.width, image.height], [80, 40]);
        assert.deepEqual(image.matrix, original.images[index]!.matrix);
        assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
        const pixels = image.decodedRgba!;
        let black = 0, white = 0, transparent = 0;
        for (let at = 0; at < pixels.length; at += 4) {
          assert.equal(pixels[at + 3], source[at + 3], "unchanged alpha");
          if (!pixels[at + 3]) {transparent++; continue;}
          const value = expected.black.includes([...source.subarray(at, at + 3)].join(",")) ? 0 : 255;
          assert.deepEqual([...pixels.subarray(at, at + 3)], [value, value, value], `${story} threshold ${expected.threshold}, pixel ${at / 4}`);
          if (value) white++; else black++;
        }
        assert.deepEqual([black, white, transparent], [expected.count, 2400 - expected.count, 800]);
      }
    }
  }
});

it("keeps different thresholds on two header pictures sharing the same bitmap", async () => {
  const entries = readZipArchiveEntries(document("header", 0)), path = "word/audit-header.xml";
  const xml = new TextDecoder().decode(entries.get(path));
  const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
  entries.set(path, encode(xml.replace(drawing, drawing + drawing.replace('thresh="0"', 'thresh="100000"'))));
  const pdf = await convert(createStoredZipArchive(Object.fromEntries(entries)));
  for (let page = 0; page < pdf.pageCount; page++) {
    const images = pdf.getPage(page).evaluateDisplayList().images;
    assert.equal(images.length, 2);
    for (const [index, image] of images.entries()) {
      const pixels = image.decodedRgba!;
      for (let at = 0; at < pixels.length; at += 4)
        if (pixels[at + 3]) assert.deepEqual([...pixels.subarray(at, at + 3)], [0, 0, 0].fill(index ? 0 : 255));
    }
  }
});

for (const [story, invalid] of [["body", -1], ["header", 100001], ["footer", NaN]] as const)
it(`rejects an invalid ${story} threshold without replacing existing output`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(story, invalid), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.ok(stderr.includes("Invalid DOCX picture bilevel threshold"), stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
