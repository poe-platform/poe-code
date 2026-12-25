import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument, encodePng } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const media = encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)});
const fixture = new Uint8Array(readFileSync(new URL("./fixtures/odt-images/rich.odt", import.meta.url)));
const oracle = PdfDocument.load(new Uint8Array(readFileSync(new URL("./fixtures/odt-images/wasm.pdf", import.meta.url))));
const previous = Uint8Array.of(1, 2, 3);
function document(href = "./Pictures/red%20%26%20blue.png", position = 'text:anchor-type="as-char"', include = true) {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text><text:p>Before</text:p><text:p><draw:frame ${position} svg:width="2.54cm" svg:height="12.7mm"><draw:image xlink:href="${href}"/></draw:frame></text:p><text:p>After</text:p></office:text></office:body></office:document-content>`),
    ...(include ? {"Pictures/red & blue.png": media} : {})
  });
}
const modes = ["sync", "async", "retained", "command"] as const;
async function convert(mode: typeof modes[number], input: Uint8Array, format = "pdf") {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const path = `/doc.${format}`, files = new Map([["/doc.odt", input], [path, previous]]);
  await writeFuseFile(fs, "/doc.odt", input); await writeFuseFile(fs, path, previous);
  const args = ["--headless", "--convert-to", format, "--outdir", "/", "/doc.odt"];
  let stderr = "";
  const sink = {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }};
  const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "retained"
    ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: sink})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: sink});
  assert.deepEqual(mode === "sync" || mode === "async" ? files.get("/doc.odt") : await readFuseFile(fs, "/doc.odt"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.odt", `doc.${format}`].sort());
  return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output: mode === "sync" || mode === "async" ? files.get(path)! : await readFuseFile(fs, path)};
}

for (const mode of modes) it(`preserves the embedded ODT image and body marker from the WASM fixture (${mode})`, async () => {
  const result = await convert(mode, fixture);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(result.output), display = pdf.getPage(0).evaluateDisplayList();
  const expected = oracle.getPage(0).evaluateDisplayList().images;
  assert.equal(pdf.pageCount, 1);
  assert.equal(display.images.length, expected.length);
  assert.equal(display.images.length, 1);
  assert.ok(pdf.extractText().includes("ROUNDTRIP marker"));
  assert.deepEqual(display.images[0]!.matrix.slice(0, 4), [36, 0, 0, 36]);
});

for (const mode of modes) it(`resolves packaged image URLs and preserves inline order and page offsets (${mode})`, async () => {
  for (const position of ['text:anchor-type="as-char"', 'text:anchor-type="page" svg:x="2in" svg:y="72pt"']) {
    const result = await convert(mode, document(undefined, position));
    assert.equal(result.exitCode, 0, result.stderr);
    const page = PdfDocument.load(result.output).getPage(0), display = page.evaluateDisplayList();
    assert.equal(display.images.length, 1);
    assert.deepEqual(display.images[0]!.matrix.slice(0, 4), [72, 0, 0, 36]);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "BeforeAfter");
    if (position.includes('"page"')) assert.deepEqual(display.images[0]!.matrix.slice(4), [144, page.height - 72 - 36]);
    else {
      const before = display.glyphs[0]!.baselineY, after = display.glyphs.find(glyph => glyph.unicode === "A")!.baselineY;
      assert.ok(before > display.images[0]!.matrix[5]! + 36);
      assert.ok(after < display.images[0]!.matrix[5]!);
    }
  }
});

for (const mode of modes) it(`reports missing or external ODT resources without publishing partial output (${mode})`, async () => {
  for (const href of ["Pictures/missing.png", "../secret.png", "/secret.png", "https://example.test/image.png", "file:///secret.png"]) {
    const result = await convert(mode, document(href));
    assert.equal(result.exitCode, 1, href);
    assert.match(result.stderr, /ODT.*image/i);
    assert.deepEqual(result.output, previous);
  }
});

for (const mode of modes) it(`keeps ordinary ODT text and text export unchanged (${mode})`, async () => {
  const input = createStoredZipArchive({"content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Plain &amp; simple</text:p></office:text></office:body></office:document-content>')});
  const result = await convert(mode, input);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(result.output);
  assert.ok(pdf.extractText().includes("Plain & simple"));
  assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 0);
  const text = await convert(mode, document("Pictures/missing.png"), "txt");
  assert.equal(text.exitCode, 0, text.stderr);
  assert.equal(new TextDecoder().decode(text.output), "Before\n\nAfter\n");
});

for (const mode of ["cancel", "budget"] as const) it(`keeps ODT image publication atomic on ${mode}`, async () => {
  const input = fixture.slice(), fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled");
  await writeFuseFile(fs, "/doc.odt", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
      controller.abort(failure); return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.odt"], {filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}}), error => mode === "budget" ? error instanceof RangeError : error === failure);
  assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.odt", "doc.pdf"]);
});

it("publishes image data in bounded chunks and cancels during retained processing", async () => {
  // Incompressible pixels keep this a multi-chunk publication after PDF compression.
  let seed = 42;
  const pixels = Uint8Array.from({length: 128 * 128 * 4}, (_, at) => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return at % 4 === 3 ? 255 : seed & 255;
  });
  const input = createStoredZipArchive({
    "content.xml": encode('<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><text:p>Before</text:p><text:p><draw:frame text:anchor-type="as-char" svg:width="72pt" svg:height="72pt"><draw:image xlink:href="Pictures/image.png"/></draw:frame></text:p><text:p>After</text:p></office>'),
    "Pictures/image.png": encodePng({width: 128, height: 128, data: pixels})
  });
  for (const cancel of [false, true]) {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancelled during retained reads");
    await writeFuseFile(fs, "/doc.odt", input); await writeFuseFile(fs, "/doc.pdf", previous);
    let reads = 0, chunks = 0, largest = 0;
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "read") return async (...args: Parameters<typeof fs.read>) => {
        const bytes = await target.read(...args);
        if (cancel && ++reads === 1) controller.abort(failure);
        return bytes;
      };
      if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => {
        assert.equal(cancel, false, "cancelled conversion must not start publication");
        return target.publish!(parent, name, (async function* () {
          for await (const bytes of source) { chunks++; largest = Math.max(largest, bytes.length); yield bytes; }
        })(), options);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    const result = runSofficeFileCli(["--convert-to", "pdf", "/doc.odt"], {filesystem, signal: controller.signal, stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
    if (cancel) {
      await assert.rejects(result, error => error === failure);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    } else {
      assert.equal((await result).exitCode, 0);
      assert.ok(chunks > 1 && largest <= 16384);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.getPage(0).evaluateDisplayList().images.length, 1);
    }
    assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.odt", "doc.pdf"]);
  }
});

for (const mode of modes) it(`honors inherited graphic margins in ODT inline image flow (${mode})`, async () => {
  const make = (margin: boolean) => createStoredZipArchive({
    "styles.xml": encode(`<office xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><style:style style:name="Base" style:family="graphic"><style:graphic-properties fo:margin="${margin ? 9 : 0}pt" fo:margin-left="${margin ? 1 : 0}in" fo:margin-right="${margin ? 18 : 0}pt"/></style:style></office>`),
    "content.xml": encode(`<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><style:style style:name="Child" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties fo:margin-bottom="${margin ? 27 : 0}pt"/></style:style><text:p><draw:frame draw:style-name="Child" text:anchor-type="as-char" svg:width="36pt" svg:height="36pt"><draw:image xlink:href="Pictures/red.png"/></draw:frame><draw:frame text:anchor-type="as-char" svg:width="36pt" svg:height="36pt"><draw:image xlink:href="Pictures/red.png"/></draw:frame></text:p><text:p>After</text:p></office>`),
    "Pictures/red.png": media
  });
  const results = [];
  for (const margin of [false, true]) {
    const result = await convert(mode, make(margin));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 1);
    results.push(pdf.getPage(0).evaluateDisplayList());
  }
  const [zero, spaced] = results;
  assert.equal(spaced!.images[0]!.matrix[4]! - zero!.images[0]!.matrix[4]!, 72);
  assert.equal(spaced!.images[1]!.matrix[4]! - zero!.images[1]!.matrix[4]!, 90);
  assert.equal(spaced!.images[0]!.matrix[5]! - zero!.images[0]!.matrix[5]!, -9);
  assert.equal(spaced!.glyphs[0]!.baselineY - zero!.glyphs[0]!.baselineY, -36);
  for (const display of results) for (const image of display.images) assert.deepEqual(image.matrix.slice(0, 4), [36, 0, 0, 36]);
});

for (const mode of modes) it(`matches the WASM graphic-margin delta and image pixels (${mode})`, async () => {
  const actual = [], expected = [];
  for (const name of ["zero", "inch"]) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-images/margin-${name}.odt`, import.meta.url)));
    const reference = PdfDocument.load(new Uint8Array(readFileSync(new URL(`./fixtures/odt-images/margin-${name}-wasm.pdf`, import.meta.url))));
    const result = await convert(mode, input);
    assert.equal(result.exitCode, 0, result.stderr);
    const image = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().images[0]!;
    const oracleImage = reference.getPage(0).evaluateDisplayList().images[0]!;
    assert.deepEqual(image.matrix.slice(0, 4), [36, 0, 0, 36]);
    assert.deepEqual(image.decodedRgba, oracleImage.decodedRgba);
    actual.push(image.matrix[4]!); expected.push(oracleImage.matrix[4]!);
  }
  assert.equal(expected[1]! - expected[0]!, 72);
  assert.equal(actual[1]! - actual[0]!, expected[1]! - expected[0]!);
});

for (const mode of modes) it(`uses right graphic margins when wrapping inline images and rejects style cycles atomically (${mode})`, async () => {
  for (const cycle of [false, true]) {
    const input = createStoredZipArchive({
      "content.xml": encode(`<office xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"><style:style style:name="Margin" style:family="graphic" ${cycle ? 'style:parent-style-name="Margin"' : ""}><style:graphic-properties fo:margin-right="450pt"/></style:style><text:p><draw:frame draw:style-name="Margin" text:anchor-type="as-char" svg:width="36pt" svg:height="36pt"><draw:image xlink:href="image.png"/></draw:frame><draw:frame text:anchor-type="as-char" svg:width="36pt" svg:height="36pt"><draw:image xlink:href="image.png"/></draw:frame></text:p></office>`),
      "image.png": media
    });
    const result = await convert(mode, input);
    if (cycle) {
      assert.equal(result.exitCode, 1);
      assert.match(result.stderr, /Cyclic ODT (graphic style|style inheritance)/);
      assert.deepEqual(result.output, previous);
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      const images = PdfDocument.load(result.output).getPage(0).evaluateDisplayList().images;
      assert.equal(images.length, 2);
      assert.equal(images[0]!.matrix[4], images[1]!.matrix[4]);
      assert.equal(images[0]!.matrix[5]! - images[1]!.matrix[5]!, 36);
    }
  }
});
