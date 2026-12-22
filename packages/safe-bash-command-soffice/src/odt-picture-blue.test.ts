import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {inflateSync} from "node:zlib";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";
import {retainPdfImage} from "./retained-pdf-image.js";
import references from "./fixtures/odt-picture-blue/wasm.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM outputs. Every decoded
// sample is retained, including JPEG rounding and blue clipping at both ends.
for (const route of ["sync", "command"] as const) for (const kind of ["png", "jpeg"])
it(`applies local ODT ${kind} blue adjustments and preserves picture/text geometry (${route})`, async () => {
  let baseline: PdfDisplayList | undefined;
  for (const reference of references.filter(item => item.kind === kind)) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-blue/${kind}-${reference.mode}.odt`, import.meta.url)));
    const original = input.slice(), files = new Map([["/doc.odt", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.odt", input);
      const args = ["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.odt"];
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0, reference.mode);
      assert.deepEqual(files.get("/doc.odt"), original);
      assert.deepEqual(await readFuseFile(fs, "/doc.odt"), original);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      if (reference.mode.endsWith("baseline")) baseline = display;
      else {
        assert.deepEqual(image.matrix, baseline!.images[0]!.matrix, reference.mode);
        assert.deepEqual(display.glyphs, baseline!.glyphs, reference.mode);
      }
      assert.deepEqual([image.width, image.height], [reference.width, reference.height]);
      if (kind === "jpeg" && reference.mode === "baseline") {
        // The unchanged JPEG remains encoded; PDF decoders differ in IDCT rounding.
        const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
        const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
          if (value.kind !== "stream") return false;
          const filter = dictGet(value.dict, "Filter");
          return filter?.kind === "name" && filter.decoded === "DCTDecode";
        });
        assert.ok(stream?.kind === "stream");
        assert.deepEqual(stream.rawBytes, media);
      } else assert.deepEqual(image.decodedRgba, new Uint8Array(Buffer.from(reference.rgba, "base64")), reference.mode);
      for (let i = 0; i < 6; i++) assert.ok(Math.abs(image.matrix[i]! - reference.matrix[i]!) <= 0.06);
      assert.equal(display.glyphs.map(g => g.unicode).join(""), reference.text);
    } finally {await fs.destroy();}
  }
});

for (const [percent, expected] of [["+50%", 173], ["-50%", 0], ["100%", 255], ["-100%", 0], ["0%", 45]] as const)
it(`retains blue ${percent} on a standalone picture and preserves alpha`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="office" xmlns:draw="draw" xmlns:text="text" xmlns:style="style" xmlns:svg="svg" xmlns:xlink="xlink"><office:automatic-styles><style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:blue="${percent}"/></style:style></office:automatic-styles><office:body><office:text><draw:frame draw:style-name="Picture" text:anchor-type="as-char" svg:width="24pt" svg:height="12pt"><draw:image xlink:href="image.png"/></draw:frame></office:text></office:body></office:document-content>`),
    "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)})
  });
  const files = new Map([["/doc.odt", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/doc.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const image = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
  assert.deepEqual(image.decodedRgba, Uint8Array.of(225, 35, expected, 128));
});

for (const cancel of [false, true]) it(`keeps blue image IO bounded and source bytes intact (cancel=${cancel})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: controller.signal});
  const png = encodePng({width: 80, height: 80, data: Uint8Array.from({length: 80 * 80 * 4}, (_, i) => [225, 35, 45, 128][i % 4]!)});
  const position = await storage.append(png), failure = new Error("cancel blue output");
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
    const result = retainPdfImage(backing, {position, size: png.length, width: 80, height: 80, blue: 25}, controller.signal);
    if (cancel) await assert.rejects(result, error => error === failure);
    else {
      const image = await result;
      assert.ok(image && "alpha" in image);
      assert.deepEqual(inflateSync(await storage.read(image.position, image.size)), Buffer.from(Uint8Array.from({length: 80 * 80 * 3}, (_, i) => [225, 35, 109][i % 3]!)));
      assert.deepEqual(await storage.read(image.alpha, 80 * 80), new Uint8Array(80 * 80).fill(128));
      assert.deepEqual(await storage.read(position, png.length), png);
    }
  } finally {await storage.close(); await fs.destroy();}
});
