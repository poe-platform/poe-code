import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {inflateSync} from "node:zlib";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {encodePng} from "@poe-code/pdf-ast";
import {retainPdfImage} from "./retained-pdf-image.js";
import {it} from "node:test";
import {PdfDocument, dictGet} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import references from "./fixtures/odt-picture-watermark/wasm.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, LibreOffice 24.8.8.
// Original ODTs and decoded PDF samples; no native or live reference converter.
for (const route of ["sync", "command"] as const) for (const kind of ["png", "jpeg"])
it(`renders ODT ${kind} watermark pixels without changing standard color or geometry (${route})`, async () => {
  let standard: ReturnType<ReturnType<ReturnType<typeof PdfDocument.load>["getPage"]>["evaluateDisplayList"]>;
  for (const reference of references.filter(item => item.kind === kind)) {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-watermark/${reference.kind}-${reference.mode}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);
  const original = input.slice(), files = new Map([["/doc.odt", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/doc.odt", input);
    const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.odt"];
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(files.get("/doc.odt"), original);
    assert.deepEqual(await readFuseFile(fs, "/doc.odt"), original);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.images.length, 1);
    const image = display.images[0]!;
    if (reference.mode === "standard") standard = display;
    else {
      assert.deepEqual(image.matrix, standard!.images[0]!.matrix);
      assert.deepEqual(display.glyphs, standard!.glyphs, "picture mode preserves all text geometry and paint");
    }
    assert.deepEqual([image.width, image.height], [reference.width, reference.height]);
    if (reference.kind === "jpeg" && reference.mode === "standard") {
      // Preserve the encoded JPEG; the PDF decoder has different IDCT rounding
      // from the recorded WASM-decoded standard bitmap.
      const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
      const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
        if (value.kind !== "stream") return false;
        const filter = dictGet(value.dict, "Filter");
        return filter?.kind === "name" && filter.decoded === "DCTDecode";
      });
      assert.ok(stream?.kind === "stream");
      assert.deepEqual(stream.rawBytes, media);
    } else assert.deepEqual(image.decodedRgba, new Uint8Array(Buffer.from(reference.rgba, "base64")));
    for (let i = 0; i < 6; i++) assert.ok(Math.abs(image.matrix[i]! - reference.matrix[i]!) <= 0.06, `image placement ${image.matrix}`);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), reference.text.map(g => g.text).join(""));
    for (let i = 0; i < reference.text.length; i++) {
      const actual = display.glyphs[i]!, expected = reference.text[i]!;
      assert.ok(Math.abs(actual.matrix[4]! - expected.x) <= 0.2, `text x ${actual.matrix[4]} vs ${expected.x}`);
      assert.ok(Math.abs(actual.baselineY - expected.y) <= 0.2, `text y ${actual.baselineY} vs ${expected.y}`);
    }
  } finally {await fs.destroy();}
  }
});

for (const route of ["sync", "async"] as const) for (const source of ["parent", "default", "override"] as const)
it(`resolves ODT watermark graphic ${source} style (${route})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office xmlns:style="style" xmlns:draw="draw"><style:default-style style:family="graphic"><style:graphic-properties draw:color-mode="${source === "parent" ? "standard" : "watermark"}"/></style:default-style><style:style style:name="Base" style:family="graphic"><style:graphic-properties ${source === "parent" ? 'draw:color-mode="watermark"' : ""}/></style:style></office>`),
    "content.xml": encode(`<office xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:style="style"><style:style style:name="Child" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties ${source === "override" ? 'draw:color-mode="standard"' : ""}/></style:style><text:p><draw:frame draw:style-name="Child" text:anchor-type="as-char" svg:width="24pt" svg:height="12pt"><draw:image xlink:href="image.png"/></draw:frame></text:p></office>`),
    "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)})
  });
  const original = input.slice(), files = new Map([["/doc.odt", input]]);
  const {runSofficeCli} = await import("./index.js");
  const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const image = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
  assert.deepEqual(image.decodedRgba, source === "override" ? Uint8Array.of(225, 35, 45, 128) : Uint8Array.of(255, 227, 230, 128));
  assert.deepEqual(files.get("/doc.odt"), original);
});

for (const cancel of [false, true]) it(`keeps watermark image IO bounded and source bytes intact (cancel=${cancel})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const png = encodePng({width: 80, height: 80, data: Uint8Array.from({length: 80 * 80 * 4}, (_, i) => [225, 35, 45, 128][i % 4]!)});
  const position = await storage.append(png), failure = new Error("cancel watermark output");
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "read") return (offset: number, length: number) => {assert.ok(length <= 16384); return target.read(offset, length);};
    if (key === "write") return (offset: number, bytes: Uint8Array) => {assert.ok(bytes.length <= 16384); return target.write(offset, bytes);};
    if (key === "append") return (bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384);
      if (cancel) controller.abort(failure);
      return target.append(bytes);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const result = retainPdfImage(backing, {position, size: png.length, width: 80, height: 80, colorMode: "watermark"}, controller.signal);
    if (cancel) await assert.rejects(result, error => error === failure);
    else {
      const image = await result;
      assert.ok(image && "alpha" in image);
      assert.deepEqual(inflateSync(await storage.read(image.position, image.size)), Buffer.from(Uint8Array.from({length: 80 * 80 * 3}, (_, i) => [255, 227, 230][i % 3]!)));
      assert.deepEqual(await storage.read(image.alpha, 80 * 80), new Uint8Array(80 * 80).fill(128));
      assert.deepEqual(await storage.read(position, png.length), png);
    }
  } finally {await storage.close(); await fs.destroy();}
});
