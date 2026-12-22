import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/odt-picture-shadow/reference.json" with {type: "json"};
import {odtPictureShadow} from "./odt-picture-shadow.js";

it("distinguishes Writer frame shadows from Draw visibility and bounds invalid widths", () => {
  for (const value of [undefined, "none", "visible", "hidden", "#303030 0pt 0pt"]) assert.equal(odtPictureShadow(value), undefined);
  assert.deepEqual(odtPictureShadow("#303030\t-3pt\n6pt"), {width: 4.5, left: true, top: false, color: [48 / 255, 48 / 255, 48 / 255]});
  for (const value of ["#zzzzzz 3pt 3pt", "#303030 3pt", "#303030 1e20pt 3pt", "#303030 999999pt 3pt"])
    assert.throws(() => odtPictureShadow(value));
});

for (const route of ["command", "sync"] as const)
it(`preserves ODT picture frame shadows and insets without moving text (${route})`, async () => {
  const baselines = new Map<string, {display: PdfDisplayList; streams: Uint8Array[]}>();
  for (const sample of reference.cases) {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-picture-frame-shadow/odt-picture-frame-shadow-${sample.file}`, import.meta.url)));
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
      assert.equal(display.paths.length, sample.rectangles.length, `${sample.file}: shadow rectangles`);
      for (const [i, expected] of sample.rectangles.entries()) {
        const path = display.paths[i]!;
        const segment = path.segments[0]!;
        assert.equal(segment.kind, "rect");
        if (segment.kind !== "rect") continue;
        const rect = [segment.x, 792 - segment.y - segment.height, segment.x + segment.width, 792 - segment.y];
        for (let j = 0; j < 4; j++) assert.ok(Math.abs(rect[j]! - expected.rect[j]!) < 0.2, `${sample.file}: shadow ${i}: ${rect} vs ${expected.rect}`);
        assert.deepEqual(Object.values(path.fillColor!).map(value => Math.round(value * 255)), expected.fill.map(value => Math.round(value * 255)));
        assert.equal(path.fillAlpha, 1, "Writer frame shadows paint opaque RGB, even at zero shadow opacity");
      }
    } finally {await fs.destroy();}
  }
});

for (const placement of ["standalone", "page", "table"] as const)
it(`keeps shadows per frame when ${placement} pictures share a resource`, async () => {
  const frame = (style: string) => `<draw:frame draw:style-name="${style}" text:anchor-type="${placement === "page" ? "page" : "as-char"}" svg:x="54pt" svg:y="72pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame>`;
  const paragraphs = `<text:p>${frame("Child")}</text:p><text:p>${frame("Plain")}</text:p>`;
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:table="table"><office:automatic-styles>
      <style:style style:name="Parent" style:family="graphic"><style:graphic-properties style:shadow="#303030 -3pt -3pt"/></style:style>
      <style:style style:name="Child" style:family="graphic" style:parent-style-name="Parent"/>
      <style:style style:name="Plain" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties style:shadow="none"/></style:style>
      </office:automatic-styles><office:body><office:text>${placement === "table" ? `<table:table><table:table-row><table:table-cell>${paragraphs}</table:table-cell></table:table-row></table:table>` : paragraphs}</office:text></office:body></office:document-content>`),
    "picture.png": encodePng({width: 1, height: 1, data: Uint8Array.of(225, 35, 45, 128)})
  });
  const files = new Map([["/doc.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/doc.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 2);
  assert.deepEqual(display.images.map(image => image.matrix.slice(0, 4)), [[69, 0, 0, 33], [72, 0, 0, 36]]);
  for (const image of display.images) assert.deepEqual(image.decodedRgba, Uint8Array.of(225, 35, 45, 128));
  assert.equal(display.paths.length, 2);
  for (const path of display.paths) assert.equal(path.fillAlpha, 1);
});

it("preserves the input and prior output when picture shadow conversion is bounded or cancelled", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/odt-docx-picture-frame-shadow/odt-picture-frame-shadow-png-se3.odt", import.meta.url)));
  for (const cancel of [false, true]) {
    const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
    try {
      await writeFuseFile(fs, "/doc.odt", input); await writeFuseFile(fs, "/doc.pdf", previous);
      await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.odt"], {
        filesystem: fs, signal: controller.signal, limits: cancel ? {} : {maxOutputBytes: 100},
        inputBudget: {check() {if (cancel) controller.abort();}},
        stdout: {async write() {}}, stderr: {async write() {}}
      }));
      assert.deepEqual(await readFuseFile(fs, "/doc.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    } finally {await fs.destroy();}
  }
});
