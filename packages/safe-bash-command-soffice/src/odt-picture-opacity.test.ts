import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import references from "./fixtures/odt-picture-opacity/wasm.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 (wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
// Original ODTs, PDF graphics-state alpha and four quadrant samples. No live oracle.
for (const route of ["command", "sync"] as const)
it(`composites ODT picture opacity without changing colors or layout (${route})`, async () => {
  const baselines = new Map<string, {display: PdfDisplayList; pixels: Uint8Array}>();
  // The synchronous reader does not import ODT page backgrounds. The command
  // renderer owns the original tinted-page conversion cases.
  for (const reference of references.filter(item => route === "command" || !item.name.includes("tinted"))) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-opacity/${reference.name}.odt`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSha256);
    const original = input.slice(), files = new Map([["/doc.odt", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.odt", input);
      const args = ["--headless", "--convert-to", "pdf", "/doc.odt"];
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0, reference.name);
      assert.deepEqual(files.get("/doc.odt"), original);
      assert.deepEqual(await readFuseFile(fs, "/doc.odt"), original);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      const key = reference.name.startsWith("inheritance-") ? "inheritance" : reference.kind;
      const imageStreams = [...pdf.cos.objects.values()].map(object => object.value).filter(value => {
        if (value.kind !== "stream") return false;
        const subtype = dictGet(value.dict, "Subtype");
        return subtype?.kind === "name" && subtype.decoded === "Image";
      });
      assert.equal(imageStreams.length, reference.alpha === 0 ? 0 : 1, `${reference.name}: no replacement bitmap or mask`);
      const stream = imageStreams[0];
      if (reference.name.endsWith("baseline")) {
        assert.ok(stream?.kind === "stream");
        baselines.set(key, {display, pixels: stream.rawBytes});
      }
      const baseline = baselines.get(key)!;
      assert.deepEqual(display.glyphs, baseline.display.glyphs, `${reference.name}: text positions and paint`);
      if (reference.alpha !== 0) {
        assert.ok(stream?.kind === "stream");
        assert.deepEqual(stream.rawBytes, baseline.pixels, `${reference.name}: original image colors`);
        assert.deepEqual(display.images[0]!.matrix, baseline.display.images[0]!.matrix);
      }
      const states = pdf.cos.resolveDict(dictGet(page.getResourcesDict(), "ExtGState"));
      const alphas = states?.entries.map(entry => dictGet(pdf.cos.resolveDict(entry.value)!, "ca")) ?? [];
      if (reference.alpha > 0 && reference.alpha < 1)
        assert.ok(alphas.some(value => value?.kind === "number" && value.value === reference.alpha), `${reference.name}: recorded PDF alpha ${reference.alpha}`);
      else assert.equal(alphas.length, 0, reference.name);
      const matrix = baseline.display.images[0]!.matrix;
      for (const [index, [x, y]] of [[0.2, 0.75], [0.72, 0.75], [0.2, 0.25], [0.72, 0.25]].entries()) {
        const bitmap = page.renderToBitmap({dpi: 72, hideText: true, cropRect: {x: Math.floor(matrix[4] + matrix[0] * x!),
          y: Math.floor(page.height - matrix[5] - matrix[3] * y!), width: 1, height: 1}});
        for (let channel = 0; channel < 3; channel++)
          assert.ok(Math.abs(bitmap.data[channel]! - reference.pixels[index]![channel]!) <= 2,
            `${reference.name}: composited quadrant ${index}: ${bitmap.data} vs ${reference.pixels[index]}`);
      }
    } finally {await fs.destroy();}
  }
});

for (const route of ["async", "sync"] as const)
for (const anchor of ["as-char", "page"])
it(`retains transparent PNG samples and picture space at zero opacity (${route}, ${anchor})`, async () => {
  let baseline: PdfDisplayList | undefined, streams: Uint8Array[] | undefined;
  for (const opacity of [100, 50, 0]) {
    const encode = (text: string) => new TextEncoder().encode(text);
    const input = createStoredZipArchive({
      "content.xml": encode(`<office xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:svg="svg" xmlns:text="text" xmlns:xlink="xlink"><office:automatic-styles><style:style style:name="Picture" style:family="graphic"><style:graphic-properties draw:image-opacity="${opacity}%"/></style:style></office:automatic-styles><office:body><office:text><text:p>Before</text:p><text:p><draw:frame draw:style-name="Picture" text:anchor-type="${anchor}" svg:width="24pt" svg:height="12pt" svg:x="144pt" svg:y="72pt"><draw:image xlink:href="image.png"/></draw:frame></text:p><text:p>After</text:p></office:text></office:body></office>`),
      "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)})
    });
    const original = input.slice(), files = new Map([["/doc.odt", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "pdf", "/doc.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/doc.odt"), original);
    const pdf = PdfDocument.load(files.get("/doc.pdf")!), page = pdf.getPage(0), display = page.evaluateDisplayList();
    const payloads = [...pdf.cos.objects.values()].flatMap(({value}) => {
      if (value.kind !== "stream") return [];
      const subtype = dictGet(value.dict, "Subtype");
      return subtype?.kind === "name" && subtype.decoded === "Image" ? [value.rawBytes] : [];
    });
    if (opacity === 100) {baseline = display; streams = payloads; assert.equal(payloads.length, 2);}
    assert.deepEqual(display.glyphs, baseline!.glyphs);
    if (opacity === 0) assert.equal(payloads.length, 0);
    else {
      assert.deepEqual(payloads, streams, "constant opacity preserves both RGB and intrinsic alpha samples");
      assert.deepEqual(display.images[0]!.matrix, baseline!.images[0]!.matrix);
    }
  }
});
