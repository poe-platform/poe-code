import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {inflateSync} from "node:zlib";
import {decodeJpegImage, decodePngImage, encodeJpegImage} from "@poe-code/image-ast";
import {PdfDocument, decodePng} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import {docxDuotoneImage} from "./docx-image-duotone.js";
import {retainPdfImage} from "./retained-pdf-image.js";

// Lossless PDF RGB samples recorded with Matbee 2.7.2 / LibreOfficeDev 24.8.8.
// Fixtures retain original document/story XML, settings, theme and image bytes;
// unused template styles and package parts are removed.
const samples = {
  plain: [[32, 64, 96], [64, 96, 128], [96, 128, 160], [128, 160, 192], [160, 192, 224], [192, 64, 32], [128, 128, 128], [0, 255, 0]],
  mono: [[58, 58, 58], [90, 90, 90], [122, 122, 122], [154, 154, 154], [186, 186, 186], [98, 98, 98], [128, 128, 128], [150, 150, 150]],
  inverse: [[197, 197, 197], [165, 165, 165], [133, 133, 133], [101, 101, 101], [69, 69, 69], [157, 157, 157], [127, 127, 127], [105, 105, 105]],
  "blue-gold": [[68, 84, 90], [97, 101, 92], [125, 120, 95], [154, 137, 98], [181, 156, 101], [104, 106, 93], [130, 122, 95], [150, 135, 97]],
  "same-color": Array.from({length: 8}, () => [175, 47, 79])
};
const endpoints = {plain: undefined, mono: ["000000", "FFFFFF"], inverse: ["FFFFFF", "000000"], "blue-gold": ["123456", "F4C36B"], "same-color": ["B03050", "B03050"]};
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.docx"];

function document(story: string, mode: keyof typeof samples, repeated = false) {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-picture-duotone/${story}.docx`, import.meta.url))));
  const path = story === "body" ? "word/document.xml" : `word/audit-${story}.xml`;
  const original = '<a:duotone><a:srgbClr val="123456"/><a:srgbClr val="F4C36B"/></a:duotone>';
  let xml = decode(parts.get(path));
  assert.ok(xml.includes(original));
  if (repeated) {
    const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
    xml = xml.replace(drawing, drawing + drawing.replace(original, ""));
  }
  const colors = endpoints[mode];
  xml = xml.replace(original, colors ? `<a:duotone>${colors.map(color => `<a:srgbClr val="${color}"/>`).join("")}</a:duotone>` : "");
  parts.set(path, encode(xml));
  return createStoredZipArchive(Object.fromEntries(parts));
}

async function convert(input: Uint8Array, failure?: "storage" | "cancellation") {
  const backing = createMemoryFuseFileSystem(), handles = new Set<unknown>(), previous = encode("previous PDF");
  const controller = new AbortController();
  let publishing = false, stderr = "";
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      publishing = true;
      if (failure === "storage") throw new Error("duotone publication failed");
      if (failure === "cancellation") {controller.abort(); controller.signal.throwIfAborted();}
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.pdf", previous);
    const operation = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += decode(bytes);}}});
    if (failure) await assert.rejects(async () => operation, failure === "storage" ? {message: "duotone publication failed"} : {name: "AbortError"});
    else assert.equal((await operation).exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.ok(publishing);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = await readFuseFile(backing, "/input.pdf");
    if (failure) {assert.deepEqual(output, previous); return;}
    return PdfDocument.load(output);
  } finally {await backing.destroy();}
}

for (const story of ["body", "header", "footer"])
it(`paints exact DOCX duotone pixels while preserving alpha, text and layout (${story})`, async () => {
  const input = document(story, "plain"), baseline = (await convert(input))!;
  const source = decodePng(readZipArchiveEntries(input).get("word/media/image1.png")!).data;
  assert.equal(baseline.pageCount, 2);
  for (const mode of Object.keys(samples) as (keyof typeof samples)[]) {
    const pdf = mode === "plain" ? baseline : (await convert(document(story, mode)))!;
    assert.equal(pdf.pageCount, baseline.pageCount);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList(), original = baseline.getPage(page).evaluateDisplayList();
      assert.deepEqual(display.glyphs, original.glyphs, "unchanged text and layout");
      assert.equal(display.images.length, story === "body" && page === 1 ? 0 : 1);
      for (const image of display.images) {
        assert.deepEqual([image.width, image.height], [80, 40]);
        assert.deepEqual(image.matrix, original.images[0]!.matrix);
        assert.deepEqual(image.matrix.slice(0, 4), [48, 0, 0, 24]);
        const pixels = image.decodedRgba!;
        assert.equal(pixels.length, source.length);
        for (let at = 0; at < pixels.length; at += 4) {
          assert.equal(pixels[at + 3], source[at + 3], "unchanged alpha");
          if (!source[at + 3]) continue;
          assert.deepEqual([...pixels.subarray(at, at + 3)], samples[mode][Math.floor(at / 4 % 80 / 10)], `${story} ${mode}, pixel ${at / 4}`);
        }
        assert.equal(pixels.filter((value, index) => index % 4 === 3 && value === 0).length, 800);
      }
    }
  }
});

it("keeps duotone and plain header pictures sharing a bitmap distinct on repeated pages", async () => {
  const pdf = (await convert(document("header", "blue-gold", true)))!;
  for (let page = 0; page < pdf.pageCount; page++) {
    const images = pdf.getPage(page).evaluateDisplayList().images;
    assert.equal(images.length, 2);
    for (const [index, image] of images.entries())
      assert.deepEqual([...image.decodedRgba!.subarray(0, 3)], samples[index ? "plain" : "blue-gold"][0]);
  }
});

it("renders duotone through buffered and synchronous APIs", async () => {
  for (const convert of [runSofficeCli, runSofficeCliSync]) for (const story of ["body", "header", "footer"]) {
    const input = document(story, "same-color");
    const files = new Map([["/input.docx", input]]);
    const result = await convert(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    const image = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
    assert.deepEqual([...image.decodedRgba!.subarray(0, 3)], [175, 47, 79]);
    assert.deepEqual(files.get("/input.docx"), input);
  }
});

for (const failure of ["storage", "cancellation"] as const)
it(`keeps duotone output atomic on ${failure}`, async () => {
  await convert(document("header", "blue-gold"), failure);
});

it("decodes JPEG duotone instead of reusing the original stream and retains its new RGB color space", async () => {
  const data = new Uint8Array(64 * 64 * 4).fill(128);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  const jpeg = encodeJpegImage({width: 64, height: 64, data, channels: 1, space: "b-w", hasAlpha: false, depth: "uchar", format: "jpeg", density: 72});
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    const position = await storage.append(jpeg);
    for (const lossless of [true, false]) {
      const image = await retainPdfImage(storage, {position, size: jpeg.length, width: 48, height: 48, duotone: [0xb03050, 0xb03050]}, signal, lossless);
      assert.ok(image && !image.chart);
      assert.notEqual(image.position, position);
      assert.equal(image.components, 3);
      const bytes = await storage.read(image.position, image.size);
      const rgb = image.jpeg ? decodeJpegImage(bytes).data.subarray(0, 3) : inflateSync(bytes).subarray(0, 3);
      for (const [channel, value] of [175, 47, 79].entries()) assert.ok(Math.abs(rgb[channel]! - value) <= (lossless ? 0 : 2));
    }
    const blip = parseXml('<a:blip xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:duotone><a:srgbClr val="B03050"/><a:srgbClr val="B03050"/></a:duotone></a:blip>');
    assert.deepEqual([...decodePngImage(docxDuotoneImage(jpeg, blip)).data.subarray(0, 3)], [175, 47, 79]);
  } finally {await storage.close(); await fs.destroy();}
});
