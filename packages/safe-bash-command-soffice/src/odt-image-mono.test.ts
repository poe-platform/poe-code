import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {decodeJpegImage, decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/odt-image-mono/reference.json" with {type: "json"};

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
async function convert(input: Uint8Array, route: "sync" | "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  if (route === "sync") {
    const files = new Map([["/input.odt", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const backing = createMemoryFuseFileSystem();
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    return PdfDocument.load(await readFuseFile(backing, "/input.pdf"));
  } finally {await backing.destroy();}
}

const encode = (text: string) => new TextEncoder().encode(text);
function document(styles: string, automatic: string, body: string, media: Uint8Array) {
  const namespaces = 'xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:fo="fo"';
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "picture.png": media
  });
}
const frame = (style = "Picture", anchor = "as-char") => `<draw:frame draw:style-name="${style}" text:anchor-type="${anchor}" svg:x="54pt" svg:y="72pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame>`;
const plain = new Uint8Array(readFileSync(new URL("./fixtures/odt-image-mono/odt-picture-color-modes-png-standard.odt", import.meta.url)));
const media = [...readZipArchiveEntries(plain)].find(([path]) => path.startsWith("Pictures/"))![1];

for (const route of ["sync", "command"] as const) it(`resolves monochrome graphic styles and keeps shared media independent (${route})`, async () => {
  for (const [name, styles, automatic, mono, anchor] of [
    ["parent", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:style>', '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"/>', true, "as-char"],
    ["default", '<style:default-style style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:default-style>', "", true, "as-char"],
    ["reset", '<style:default-style style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:default-style>', '<style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:color-mode="standard"/></style:style>', false, "as-char"],
    ["page story", '</office:styles><office:automatic-styles><style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:style></office:automatic-styles><office:styles>', "", false, "as-char"],
    ["paragraph family", "", '<style:style style:name="Picture" style:family="paragraph"><style:graphic-properties draw:color-mode="mono"/></style:style>', false, "as-char"],
    ["independent properties", '<style:style style:name="Base" style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:style>', '<style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties fo:clip="auto" style:mirror="none"/></style:style>', true, "as-char"],
    ["page anchor", "", '<style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:style>', true, "page"]
  ] as const) {
    const input = document(styles, automatic + '<style:style style:name="Standard" style:family="graphic"><style:graphic-properties draw:color-mode="standard"/></style:style>',
      `<text:p>${frame("Picture", anchor)}</text:p><text:p>${frame("Standard")}</text:p>`, media);
    const page = (await convert(input, route)).getPage(0), display = page.evaluateDisplayList();
    assert.equal(display.images.length, 2, name);
    // Foreground page-anchored pictures can paint after inline content.
    const picture = anchor === "page" ? display.images.findIndex(image => image.matrix[5] === page.height - 72 - 36) : 0;
    assert.notEqual(picture, -1, "find the authored page position");
    const rgb = (index: number) => display.images[index]!.decodedRgba!.filter((_, i) => i % 4 !== 3);
    assert.equal(hash(rgb(picture)), reference.cases.find(value => value.kind === "png" && value.mode === (mono ? "mono" : "standard"))!.pixelsSHA256, name);
    assert.equal(hash(rgb(1 - picture)), reference.cases[0]!.pixelsSHA256, "the same resource remains standard in another frame");
    assert.deepEqual(display.images[picture]!.matrix.slice(0, 4), [72, 0, 0, 36]);
    assert.deepEqual(readZipArchiveEntries(input).get("picture.png"), media);
  }
});

for (const route of ["sync", "command"] as const) it(`thresholds luminance without changing PNG opacity (${route})`, async () => {
  const rgba = Uint8Array.of(127, 127, 127, 255, 128, 128, 128, 128, 255, 0, 0, 64, 0, 255, 0, 192, 0, 0, 255, 255);
  const png = encodePng({...decodePngImage(media), width: 5, height: 1, data: rgba});
  const input = document("", '<style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:color-mode="mono"/></style:style>', `<text:p>Before${frame()}After</text:p>`, png);
  const display = (await convert(input, route)).getPage(0).evaluateDisplayList();
  const pixels = display.images[0]!.decodedRgba!;
  assert.deepEqual(pixels, Uint8Array.of(0, 0, 0, 255, 255, 255, 255, 128, 0, 0, 0, 64, 255, 255, 255, 192, 0, 0, 0, 255));
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
  assert.deepEqual(readZipArchiveEntries(input).get("picture.png"), png);
});

for (const failure of ["limit", "cancel"] as const) it(`keeps monochrome conversion atomic on ${failure}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-image-mono/odt-picture-color-modes-jpeg-mono.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: {...fs, async read(...args) {
        assert.ok(args[3] <= 16384);
        const bytes = await fs.read(...args);
        if (failure === "cancel") controller.abort(new Error("cancel monochrome"));
        return bytes;
      }}, signal: controller.signal, limits: failure === "limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => error instanceof Error && error.message.toLowerCase().includes(failure));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "command"] as const) for (const kind of ["png", "jpeg"]) {
  it(`matches recorded ODT monochrome pixels and preserves standard images (${route}, ${kind})`, async () => {
    let baseline: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]> | undefined;
    for (const expected of reference.cases.filter(value => value.kind === kind)) {
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-image-mono/${expected.file}`, import.meta.url)));
      assert.equal(hash(input), expected.sha256);
      const pdf = await convert(input, route), display = pdf.getPage(0).evaluateDisplayList();
      baseline ??= display;
      assert.equal(pdf.pageCount, 1);
      assert.equal(display.images.length, 1);
      assert.deepEqual(display.glyphs, baseline.glyphs, "preserve text and geometry");
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "AlphaGammaBodymarker");
      const image = display.images[0]!;
      assert.deepEqual(image.matrix, baseline.images[0]!.matrix);
      assert.deepEqual(image.matrix.slice(0, 4), [72, 0, 0, 36]);
      assert.deepEqual([image.width, image.height], [24, 12]);
      assert.ok(image.decodedRgba);
      if (expected.mode === "mono" || kind === "png") {
        assert.equal(hash(image.decodedRgba.filter((_, i) => i % 4 !== 3)), expected.pixelsSHA256);
      } else {
        // Preserve standard JPEG bytes/pixels; its decoder differs slightly from libjpeg.
        const media = [...readZipArchiveEntries(input)].find(([path]) => path.startsWith("Pictures/"))![1];
        const original = decodeJpegImage(media).data;
        for (const [index, value] of image.decodedRgba.entries()) assert.ok(Math.abs(value - original[index]!) <= 2);
      }
      if (expected.mode === "mono") {
        const raster = decodePngImage(pdf.getPage(0).renderToPng({scale: 1}));
        for (const [x, y, value] of [[6, 3, 0], [18, 3, 0], [6, 9, 0], [18, 9, 255]]) {
          const at = (Math.floor(pdf.getPage(0).height - image.matrix[5]! - 36 + y! * 3) * raster.width + Math.floor(image.matrix[4]! + x! * 3)) * 4;
          assert.deepEqual([...raster.data.subarray(at, at + 3)], [value, value, value]);
        }
      }
    }
  });
}
