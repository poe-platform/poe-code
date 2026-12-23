import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {inflateSync} from "node:zlib";
import {createHash} from "node:crypto";
import {decodePngImage, encodePngImage} from "@poe-code/image-ast";
import transparentColors from "./fixtures/docx-pdf-transparent-color.json" with {type: "json"};
import {PdfDocument, decodePng, dictGet} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import {retainPdfImage} from "./retained-pdf-image.js";

// Recorded lossless LibreOfficeDev 24.8.8.0.0 (Matbee 2.7.2) PNG controls.
// These existing fixtures use the identical 80x40 RGBA source from that recording.
// Exact 204060 -> B03050 has alpha 254; near1 (214161) has alpha 255.
// Transparent holes remain transparent; all six other controls are unchanged.
const cases = [
  {name: "plain"},
  {name: "exact", from: "204060", to: "B03050", alpha: 254},
  {name: "near1", from: "214161", to: "B03050", alpha: 255},
  {name: "outside2", from: "224262", to: "B03050"},
  {name: "near9", from: "294969", to: "B03050"},
  {name: "outside10", from: "2A4A6A", to: "B03050"},
  {name: "absent", from: "112233", to: "B03050"},
  {name: "same", from: "204060", to: "204060"}
];
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function document(story: string, from?: string, to = "B03050", repeated = false, alpha?: number | string, imageMode = "rgba") {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/docx-pdf-contrast/${story}.docx`, import.meta.url))));
  const path = story === "body" ? "word/document.xml" : `word/audit-${story}.xml`;
  let xml = decode(parts.get(path));
  const effect = from === undefined ? "" : `<a:clrChange><a:clrFrom><a:srgbClr val="${from}"/></a:clrFrom><a:clrTo><a:srgbClr val="${to}">${alpha === undefined ? "" : `<a:alpha val="${alpha}"/>`}</a:srgbClr></a:clrTo></a:clrChange>`;
  assert.ok(xml.includes('<a:lum contrast="20000"/>'));
  xml = xml.replace('<a:lum contrast="20000"/>', effect);
  if (repeated) {
    const drawing = xml.slice(xml.indexOf("<w:drawing>"), xml.indexOf("</w:drawing>") + "</w:drawing>".length);
    xml = xml.replace(drawing, drawing + drawing.replace('val="B03050"', 'val="00AA55"') + drawing.replace(effect, ""));
  }
  parts.set(path, encode(xml));
  if (imageMode !== "rgba") {
    const image = decodePngImage(parts.get("word/media/image1.png")!);
    if (imageMode === "rgb") for (let pixel = 3; pixel < image.data.length; pixel += 4) image.data[pixel] = 255;
    if (imageMode === "partial") for (let pixel = 0; pixel < 80 * 40; pixel++) {
      if (pixel % 80 < 10) image.data[pixel * 4 + 3] = 128;
    }
    parts.set("word/media/image1.png", encodePngImage({...image, channels: imageMode === "rgb" ? 3 : 4, hasAlpha: imageMode !== "rgb"}));
  }
  return createStoredZipArchive(Object.fromEntries(parts));
}
async function convert(input: Uint8Array, failure?: "invalid" | "storage" | "cancel" | "limit") {
  const controller = new AbortController();
  const backing = createMemoryFuseFileSystem(), handles = new Set<unknown>(), previous = encode("previous PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (failure === "storage") throw new Error("color replacement publication failed");
      if (failure === "cancel") {controller.abort(); controller.signal.throwIfAborted();}
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.pdf", previous);
    let stderr = "";
    const operation = createSofficeCommand(failure === "limit" ? {limits: {maxOutputBytes: 100}} : {}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "--outdir", "/", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += decode(bytes);}}});
    if (failure && failure !== "invalid")
      await assert.rejects(async () => operation, failure === "storage" ? {message: "color replacement publication failed"} : {name: failure === "cancel" ? "AbortError" : "RangeError"});
    else assert.equal((await operation).exitCode, failure === "invalid" ? 1 : 0, stderr);
    if (failure === "invalid") assert.ok(stderr.includes("Invalid DOCX picture color replacement"), stderr);
    else assert.equal(stderr, "");
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = await readFuseFile(backing, "/input.pdf");
    if (failure) {assert.deepEqual(output, previous); return;}
    return PdfDocument.load(output);
  } finally {await backing.destroy();}
}

// Raw RGB and SMask are checked separately: display-list decoding can hide RGB
// under transparent pixels, which still affects image filtering at the edges.
for (const story of ["body", "header", "footer"])
it(`renders recorded transparent-color PNG controls (${story})`, async () => {
  const baseline = (await convert(document(story)))!;
  for (const sample of transparentColors.cases.filter(sample => sample.story === story)) {
    const [from, to, alpha] = sample.effect as [string, string, number | null] | null ?? [];
    const input = document(story, from, to, false, alpha ?? undefined, sample.imageMode);
    const pdf = (await convert(input))!;
    assert.equal(pdf.pageCount, baseline.pageCount);
    for (let page = 0; page < pdf.pageCount; page++) {
      const actual = pdf.getPage(page).evaluateDisplayList(), original = baseline.getPage(page).evaluateDisplayList();
      assert.deepEqual(actual.glyphs, original.glyphs, sample.mode);
      assert.deepEqual(actual.images.map(image => [image.width, image.height, image.matrix]), original.images.map(image => [image.width, image.height, image.matrix]));
    }
    let images = 0;
    for (const {value} of pdf.cos.objects.values()) {
      if (value.kind !== "stream") continue;
      const subtype = dictGet(value.dict, "Subtype"), space = dictGet(value.dict, "ColorSpace");
      if (subtype?.kind !== "name" || subtype.decoded !== "Image" || space?.kind !== "name" || space.decoded !== "DeviceRGB") continue;
      const rgb = pdf.cos.decodeStream(value), mask = pdf.cos.resolve(dictGet(value.dict, "SMask"));
      const alpha = mask?.kind === "stream" ? pdf.cos.decodeStream(mask) : new Uint8Array(80 * 40).fill(255);
      const rgba = new Uint8Array(80 * 40 * 4);
      for (let pixel = 0; pixel < 80 * 40; pixel++) {
        rgba.set(rgb.subarray(pixel * 3, pixel * 3 + 3), pixel * 4);
        rgba[pixel * 4 + 3] = alpha[pixel]!;
      }
      assert.equal(createHash("sha256").update(rgba).digest("hex"), sample.rgbaSha256, `${sample.imageMode} ${sample.mode}: raw RGB and alpha`);
      images++;
    }
    assert.ok(images > 0);
  }
});

for (const [story, route, imageMode] of [["body", "sync", "partial"], ["header", "sync", "rgba"], ["footer", "sync", "rgb"], ["header", "buffered", "rgba"]])
it(`renders transparent-color through ${route} (${story}, ${imageMode})`, async () => {
  const input = document(story!, "204060", "204060", false, 50000, imageMode), files = new Map([["/input.docx", input]]);
  const args = ["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "/input.docx"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!.decodedRgba!.subarray(0, 4)], [32, 64, 96, imageMode === "rgb" ? 255 : 127]);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const alpha of ["", "-1", "100001", "half"])
it(`rejects malformed replacement alpha ${JSON.stringify(alpha)} atomically`, async () => {
  await convert(document("header", "204060", "204060", false, alpha), "invalid");
});

for (const failure of ["storage", "cancel", "limit"] as const)
it(`keeps transparent-color PDF publication atomic on ${failure}`, async () => {
  await convert(document("header", "204060", "204060", false, 50000), failure);
});

it("keeps different destination alpha per picture sharing one header bitmap", async () => {
  const parts = readZipArchiveEntries(document("header", "204060", "B03050", true, 50000));
  const path = "word/audit-header.xml";
  parts.set(path, encode(decode(parts.get(path)).replace('val="00AA55"><a:alpha val="50000"', 'val="B03050"><a:alpha val="0"')));
  const pdf = (await convert(createStoredZipArchive(Object.fromEntries(parts))))!;
  for (let page = 0; page < pdf.pageCount; page++)
    assert.deepEqual(pdf.getPage(page).evaluateDisplayList().images.map(image => image.decodedRgba![3]), [127, 0, 255]);
});

it("keeps destination-alpha replacement scoped to PNG after JPEG replacement support", async () => {
  const jpegParts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-jpeg-colors/body.docx", import.meta.url))));
  const jpeg = [...jpegParts].find(([path]) => path.startsWith("word/media/"))![1];
  const images = [];
  for (const replaced of [false, true]) {
    const parts = readZipArchiveEntries(document("body", replaced ? "404040" : undefined, "B03050", false, 0));
    parts.set("word/media/image1.png", jpeg);
    const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/input.docx", input]]);
    const pdf = (await convert(input))!;
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    images.push([pdf.getPage(0).evaluateDisplayList().images[0]!.decodedRgba,
      PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!.decodedRgba]);
  }
  assert.deepEqual(images[1], images[0]);
});

for (const story of ["body", "header", "footer"])
it(`replaces explicit PNG colors with recorded tolerance and alpha (${story})`, async () => {
  const plain = document(story), baseline = (await convert(plain))!;
  const source = decodePng(readZipArchiveEntries(plain).get("word/media/image1.png")!).data;
  for (const expected of cases) {
    const pdf = expected.name === "plain" ? baseline : (await convert(document(story, expected.from, expected.to)))!;
    assert.equal(pdf.pageCount, 2);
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
          const replaced = expected.alpha !== undefined && at / 4 % 80 < 10;
          const alpha = replaced && source[at + 3] ? expected.alpha : source[at + 3];
          assert.equal(pixels[at + 3], alpha, `${expected.name}: pixel ${at / 4} alpha`);
          if (!alpha) continue;
          assert.deepEqual([...pixels.subarray(at, at + 3)], replaced ? [176, 48, 80] : [...source.subarray(at, at + 3)], `${expected.name}: pixel ${at / 4} RGB`);
        }
        assert.equal(pixels.filter((value, index) => index % 4 === 3 && value === 0).length, 800);
      }
    }
  }
});

for (const story of ["body", "header"])
it(`keeps color replacement per picture when ${story} images share a bitmap`, async () => {
  const pdf = (await convert(document(story, "204060", "B03050", true)))!;
  const images = pdf.getPage(0).evaluateDisplayList().images;
  assert.equal(images.length, 3);
  for (const [index, expected] of [[176, 48, 80, 254], [0, 170, 85, 254], [32, 64, 96, 255]].entries())
    assert.deepEqual([...images[index]!.decodedRgba!.subarray(0, 4)], expected);
});

it("shares PNG color replacement with the buffered API", async () => {
  const input = document("footer", "214161"), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":{"type":"boolean","value":"true"}}', "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!.decodedRgba!.subarray(0, 4)], [176, 48, 80, 255]);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const story of ["body", "header", "footer"])
it(`applies PNG color replacement through the synchronous API (${story})`, () => {
  const input = document(story, "204060"), files = new Map([["/input.docx", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual([...PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!.decodedRgba!.subarray(0, 4)], [176, 48, 80, 254]);
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const [story, invalid] of [["body", "12345"], ["header", "zzzzzz"], ["footer", "1234567"]])
it(`rejects malformed ${story} color replacement atomically`, async () => {
  await convert(document(story!, invalid), "invalid");
});

for (const failure of ["storage", "cancel", "limit"] as const)
it(`keeps recolored PDF publication atomic on ${failure}`, async () => {
  await convert(document("header", "204060"), failure);
});

for (const alpha of [undefined, 127]) for (const cancel of [false, true]) it(`propagates ${cancel ? "cancellation" : "storage failure"} while replacing pixels (alpha=${alpha})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const png = readZipArchiveEntries(document("body")).get("word/media/image1.png")!;
  const position = await storage.append(png), failure = new Error("replacement interrupted");
  let interrupted = false;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "write") return async (offset: number, bytes: Uint8Array) => {
      if (bytes[0] === 176 && bytes[1] === 48 && bytes[2] === 80 && bytes[3] === (alpha ?? 254)) {
        interrupted = true;
        if (cancel) controller.abort(failure);
        else throw failure;
      }
      return target.write(offset, bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(retainPdfImage(backing, {position, size: png.length, width: 48, height: 24, colorReplacement: alpha === undefined ? [0x204060, 0xb03050] : [0x204060, 0xb03050, alpha]}, controller.signal), error => error === failure);
    assert.ok(interrupted);
    if (!cancel) assert.deepEqual(await storage.read(position, png.length), png);
  } finally {await storage.close(); await fs.destroy();}
});

for (const [format, fixture] of [["BMP", "docx-pdf-bmp/body-bmp"], ["GIF", "docx-gif-pdf/body-gif-indexed"]]) it(`does not apply PNG color replacement rules to ${format} pictures`, async () => {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.docx`, import.meta.url))));
  const bmp = [...parts].find(([path]) => path.startsWith("word/media/"))![1];
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  try {
    const position = await storage.append(bmp), image = {position, size: bmp.length, width: 48, height: 24};
    const plain = (await retainPdfImage(storage, image, signal))!;
    const pixels = inflateSync(await storage.read(plain.position, plain.size));
    const from = pixels[0]! * 65536 + pixels[1]! * 256 + pixels[2]!;
    const changed = (await retainPdfImage(storage, {...image, colorReplacement: [from, 0xb03050]}, signal))!;
    assert.deepEqual(inflateSync(await storage.read(changed.position, changed.size)), pixels);
    assert.equal(!!changed.alpha, !!plain.alpha);
    if (plain.alpha) assert.deepEqual(await storage.read(changed.alpha!, changed.width * changed.height), await storage.read(plain.alpha, plain.width * plain.height));
  } finally {await storage.close(); await fs.destroy();}
});
