import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/odt-picture-draw-shadow/reference.json" with {type: "json"};

for (const route of ["command", "sync"] as const)
it(`paints ODT Draw picture hard shadows without moving pictures or text (${route})`, async t => {
  const baselines = new Map<string, {display: PdfDisplayList; streams: Uint8Array[]}>();
  for (const sample of reference.cases) await t.test(sample.file, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-draw-shadow/${sample.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    const original = input.slice(), files = new Map([["/doc.odt", input]]), backing = createMemoryFuseFileSystem();
    const fs = {...backing,
      async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
      async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
    };
    try {
      await writeFuseFile(backing, "/doc.odt", input);
      const args = ["--headless", "--convert-to", "pdf", "/doc.odt"];
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(files.get("/doc.odt"), original);
      assert.deepEqual(await readFuseFile(backing, "/doc.odt"), original);
      const pdf = PdfDocument.load(route === "sync" ? files.get("/doc.pdf")! : await readFuseFile(backing, "/doc.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      const streams = [...pdf.cos.objects.values()].flatMap(({value}) => {
        if (value.kind !== "stream") return [];
        const subtype = dictGet(value.dict, "Subtype");
        return subtype?.kind === "name" && subtype.decoded === "Image" ? [value.rawBytes] : [];
      });
      if (sample.mode === "baseline") baselines.set(sample.kind, {display, streams});
      const baseline = baselines.get(sample.kind)!;
      assert.deepEqual(display.glyphs, baseline.display.glyphs, "text positions and paint");
      assert.deepEqual(display.images, baseline.display.images, "image placement, pixels and alpha");
      assert.deepEqual(streams, baseline.streams, "encoded image bytes");
      assert.equal(display.paths.length, sample.shapes.length, "shadow paint count");
      for (const [i, expected] of sample.shapes.entries()) {
        const path = display.paths[i]!;
        assert.equal(path.fillAlpha, sample.alpha);
        const rect = path.segments[0]!;
        assert.equal(rect.kind, "rect");
        if (rect.kind !== "rect") assert.fail("expected a shadow rectangle");
        const bounds = [rect.x, page.height - rect.y - rect.height, rect.x + rect.width, page.height - rect.y];
        for (let edge = 0; edge < 4; edge++) assert.ok(Math.abs(bounds[edge]! - expected.rect[edge]!) < 0.06,
          `shadow edge ${edge}: ${bounds[edge]} vs ${expected.rect[edge]}`);
        assert.ok(path.fillColor);
        for (const [channel, name] of (["r", "g", "b"] as const).entries()) assert.ok(Math.abs(path.fillColor[name] - expected.fill[channel]!) < 0.00001);
      }
      if (sample.mode.startsWith("opacity")) {
        const bitmap = page.renderToBitmap({dpi: 72, hideText: true, cropRect: {x: 178, y: 50, width: 1, height: 1}});
        for (let channel = 0; channel < 3; channel++) assert.ok(Math.abs(bitmap.data[channel]! - sample.pixel[channel]!) <= 1,
          `shadow alpha composition: ${bitmap.data} vs ${sample.pixel}`);
      }
    } finally {await fs.destroy();}
  });
});

// Standalone/page/table images use a different retained record from inline images.
for (const [route, placement] of [["async", "standalone"], ["async", "page"], ["async", "table"], ["sync", "standalone"], ["sync", "page"]] as const)
it(`keeps Draw shadows separate from Writer frames and later pictures (${route}, ${placement})`, async () => {
  const frame = (style: string) => `<text:p><draw:frame draw:style-name="${style}" text:anchor-type="${placement === "page" ? "page" : "as-char"}" svg:x="54pt" svg:y="72pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame></text:p>`;
  const paragraphs = ["Draw", "Writer", "Hidden"].map(frame).join("");
  const props = 'style:run-through="foreground" draw:shadow="visible" draw:shadow-offset-x="-3pt" draw:shadow-offset-y="6pt" draw:shadow-color="#c02040" draw:shadow-opacity="50%"';
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:table="table"><office:automatic-styles>
      <style:style style:name="Draw" style:family="graphic"><style:graphic-properties ${props}/></style:style>
      <style:style style:name="Writer" style:family="graphic" style:parent-style-name="Graphics"><style:graphic-properties ${props}/></style:style>
      <style:style style:name="Hidden" style:family="graphic"><style:graphic-properties style:run-through="foreground" draw:shadow="hidden"/></style:style>
      </office:automatic-styles><office:body><office:text>${placement === "table" ? `<table:table><table:table-row><table:table-cell>${paragraphs}</table:table-cell></table:table-row></table:table>` : paragraphs}</office:text></office:body></office:document-content>`),
    "picture.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 255)})
  });
  const files = new Map([["/doc.odt", input]]), args = ["--convert-to", "pdf", "/doc.odt"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const page = PdfDocument.load(files.get("/doc.pdf")!).getPage(0), display = page.evaluateDisplayList();
  assert.equal(display.images.length, 3);
  assert.equal(display.paths.length, 1, "only the Draw picture paints a shadow");
  const path = display.paths[0]!, rect = path.segments[0]!;
  assert.equal(path.fillAlpha, 0.5);
  assert.ok(rect.kind === "rect");
  const image = display.images[0]!;
  assert.equal(rect.x, image.matrix[4] - 3);
  assert.equal(rect.y, image.matrix[5] - 6);
  assert.equal(rect.width, 72);
  assert.equal(rect.height, 36);
  for (const picture of display.images) {
    const pixel = page.renderToBitmap({dpi: 72, cropRect: {x: Math.floor(picture.matrix[4] + 36), y: Math.floor(page.height - picture.matrix[5] - 18), width: 1, height: 1}});
    assert.deepEqual([...pixel.data], [225, 35, 45, 255], "picture stays opaque in front of the shadow");
  }
});
