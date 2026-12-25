import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/odt-picture-rotation/reference.json" with {type: "json"};

for (const kind of ["png", "jpeg"]) it(`retains ODT picture rotation, occupied bounds and text placement (${kind})`, async () => {
  let plain: Uint8Array | undefined;
  for (const expected of reference.cases.filter(value => value.file.startsWith(kind))) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-picture-rotation/${expected.file}`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const command = createSofficeCommand();
      const result = await command.execute({command: command.name, cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.odt"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0, expected.file);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), "AlphaGammaBodymarker");
      let offset = 0;
      for (const span of expected.text) {
        const glyph = display.glyphs[offset]!;
        assert.ok(Math.abs(glyph.matrix[4] - span.origin[0]!) < 0.2, `${expected.file}: text x ${glyph.matrix[4]} vs ${span.origin[0]}`);
        assert.ok(Math.abs(792 - glyph.baselineY - span.origin[1]!) < 0.15, `${expected.file}: text baseline ${792 - glyph.baselineY} vs ${span.origin[1]}`);
        offset += span.text.length;
      }
      assert.equal(display.images.length, 1);
      const image = display.images[0]!;
      plain ??= image.decodedRgba;
      assert.deepEqual(image.decodedRgba, plain, "rotation preserves the original image resource");
      const [a, b, c, d, e, f] = image.matrix;
      const angle = expected.rotation * Math.PI / 180, flip = expected.horizontal ? -1 : 1;
      const matrix = [72 * Math.cos(angle) * flip, -72 * Math.sin(angle) * flip, 36 * Math.sin(angle), 36 * Math.cos(angle)];
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(image.matrix[i]! - matrix[i]!) < 0.001, `${expected.file}: matrix ${image.matrix}, expected ${matrix}`);
      const xs = [e, e + a, e + c, e + a + c], ys = [f, f + b, f + d, f + b + d];
      const bounds = [Math.min(...xs), 792 - Math.max(...ys), Math.max(...xs), 792 - Math.min(...ys)];
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(bounds[i]! - expected.bounds[i]!) < 0.15, `${expected.file}: bounds ${bounds}, expected ${expected.bounds}`);
    } finally {await fs.destroy();}
  }
});

it("retains ODT picture rotation through the synchronous API", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-picture-rotation/png-rotate90.odt", import.meta.url)));
  const files = new Map([["/input.odt", input]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0);
  const image = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().images[0]!;
  assert.deepEqual(image.matrix.slice(0, 4), [0, -72, 36, 0]);
  assert.deepEqual(files.get("/input.odt"), input);
});

for (const anchor of ["as-char", "page", "invalid"] as const) it(`handles standalone ODT picture rotation (${anchor})`, async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/odt-picture-rotation/png-plain.odt", import.meta.url)));
  const {createStoredZipArchive, readZipArchiveEntries, runSofficeCli} = await import("./index.js");
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink"><office:body><office:text><text:p><draw:frame text:anchor-type="${anchor === "page" ? "page" : "as-char"}" svg:width="1.0004in" svg:height="0.5004in" draw:transform="rotate (${anchor === "invalid" ? "NaN" : "-1.5707963267949"}) translate (90pt 54pt)"><draw:image xlink:href="picture.png"/></draw:frame></text:p><text:p>After</text:p></office:text></office:body></office:document-content>`),
    "picture.png": [...readZipArchiveEntries(source)].find(([name]) => name.startsWith("Pictures/"))![1]
  });
  const previous = Uint8Array.of(1, 2, 3), files = new Map([["/input.odt", input], ["/input.pdf", previous]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
  assert.deepEqual(files.get("/input.odt"), input);
  if (anchor === "invalid") {
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /Invalid ODF draw transform/);
    assert.deepEqual(files.get("/input.pdf"), previous);
    return;
  }
  assert.equal(result.exitCode, 0);
  const display = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList(), image = display.images[0]!;
  assert.deepEqual(image.matrix.slice(0, 4), [0, -72, 36, 0]);
  const bottom = image.matrix[5] - 72;
  if (anchor === "page") assert.deepEqual(image.matrix.slice(4), [54, 738]);
  else assert.ok(display.glyphs[0]!.baselineY < bottom, "following text clears the rotated picture");
});
