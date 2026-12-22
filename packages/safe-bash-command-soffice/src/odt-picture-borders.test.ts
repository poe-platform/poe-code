import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/odt-picture-borders/reference.json" with {type: "json"};

for (const route of ["command", "sync"] as const)
it(`preserves ODT picture edges and insets without moving text (${route})`, async () => {
  const baselines = new Map<string, {display: PdfDisplayList; streams: Uint8Array[]}>();
  for (const sample of reference.cases) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-picture-borders/${sample.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const original = input.slice(), files = new Map([["/doc.odt", input]]), fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/doc.odt", input);
      const args = ["--headless", "--convert-to", "pdf", "/doc.odt"];
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0, sample.file);
      assert.deepEqual(files.get("/doc.odt"), original);
      assert.deepEqual(await readFuseFile(fs, "/doc.odt"), original);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
      assert.equal(pdf.pageCount, 1);
      const display = pdf.getPage(0).evaluateDisplayList();
      const streams = [...pdf.cos.objects.values()].flatMap(({value}) => {
        if (value.kind !== "stream") return [];
        const subtype = dictGet(value.dict, "Subtype");
        return subtype?.kind === "name" && subtype.decoded === "Image" ? [value.rawBytes] : [];
      });
      const kind = sample.file.split("-")[0]!;
      if (sample.file.includes("baseline")) baselines.set(kind, {display, streams});
      const baseline = baselines.get(kind)!;
      assert.deepEqual(display.glyphs, baseline.display.glyphs, `${sample.file}: all text positions and paint`);
      assert.deepEqual(streams, baseline.streams, `${sample.file}: encoded image bytes`);
      assert.equal(display.images.length, 1);
      const image = display.images[0]!, plain = baseline.display.images[0]!;
      assert.deepEqual(image.decodedRgba, plain.decodedRgba, `${sample.file}: decoded colors`);
      assert.deepEqual([image.width, image.height], [24, 12]);
      const bounds = (matrix: readonly number[]) => [matrix[4]!, 792 - matrix[5]! - matrix[3]!, matrix[4]! + matrix[0]!, 792 - matrix[5]!];
      const before = bounds(plain.matrix), after = bounds(image.matrix);
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(after[i]! - before[i]! - sample.inset[i]!) < 0.001, `${sample.file}: inset ${i}`);
      assert.equal(display.paths.length, sample.strokes.length, `${sample.file}: edge strokes`);
      // Recorded original-ODT strokes, allowing Writer's sub-twip origin rounding.
      for (const [i, expected] of sample.strokes.entries()) {
        const path = display.paths[i]!, [start, end] = path.segments;
        assert.ok(start?.kind === "move" && end?.kind === "line");
        const rect = [Math.min(start.x, end.x), 792 - Math.max(start.y, end.y), Math.max(start.x, end.x), 792 - Math.min(start.y, end.y)];
        for (let j = 0; j < 4; j++) assert.ok(Math.abs(rect[j]! - expected.rect[j]!) < 0.2, `${sample.file}: stroke ${i}: ${rect} vs ${expected.rect}`);
        assert.equal(path.strokeWidth, expected.width);
        const [r, g, b] = expected.color;
        assert.deepEqual(path.strokeColor, {r, g, b});
      }
    } finally {await fs.destroy();}
  }
});

for (const placement of ["standalone", "page", "table"] as const)
it(`keeps borders per frame when ${placement} pictures share a resource`, async () => {
  const frame = (style: string) => `<draw:frame draw:style-name="${style}" text:anchor-type="${placement === "page" ? "page" : "as-char"}" svg:x="54pt" svg:y="72pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame>`;
  const paragraphs = `<text:p>${frame("Sides")}</text:p><text:p>${frame("Plain")}</text:p>`;
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:table="table" xmlns:fo="fo"><office:automatic-styles>
      <style:style style:name="Parent" style:family="graphic"><style:graphic-properties fo:border="3pt double #ff0000"/></style:style>
      <style:style style:name="Sides" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties fo:border-top="none" fo:border-right="none" fo:border-left="2pt solid #ff0000" fo:border-bottom="3pt solid #0000ff"/></style:style>
      </office:automatic-styles><office:body><office:text>${placement === "table" ? `<table:table><table:table-row><table:table-cell>${paragraphs}</table:table-cell></table:table-row></table:table>` : paragraphs}</office:text></office:body></office:document-content>`),
    "picture.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)})
  });
  const files = new Map([["/doc.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/doc.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 2);
  assert.deepEqual(display.images.map(image => image.matrix.slice(0, 4)), [[70, 0, 0, 33], [72, 0, 0, 36]]);
  for (const image of display.images) assert.deepEqual(image.decodedRgba, Uint8Array.of(225, 35, 45, 128));
  assert.deepEqual(display.paths.map(path => [path.strokeWidth, path.strokeColor]), [[3, {r: 0, g: 0, b: 1}], [2, {r: 1, g: 0, b: 0}]]);
});

it("fails atomically on an invalid picture border", async () => {
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode('<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:fo="fo"><office:automatic-styles><style:style style:name="Bad" style:family="graphic"><style:graphic-properties fo:border="-3pt solid #ff0000"/></style:style></office:automatic-styles><office:body><office:text><text:p><draw:frame draw:style-name="Bad" text:anchor-type="as-char" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame></text:p></office:text></office:body></office:document-content>'),
    "picture.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 255)})
  });
  for (const sync of [false, true]) {
    const old = Uint8Array.of(1, 2, 3), files = new Map([["/doc.odt", input], ["/doc.pdf", old]]);
    const args = ["--convert-to", "pdf", "/doc.odt"];
    const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("Invalid ODF cell border width"));
    assert.deepEqual(files.get("/doc.odt"), input);
    assert.deepEqual(files.get("/doc.pdf"), old);
  }
});
