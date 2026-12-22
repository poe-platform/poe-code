import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, dictGet, encodePng, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/odt-picture-padding/reference.json" with {type: "json"};

for (const route of ["command", "sync"] as const)
it(`insets ODT pictures by frame padding without changing media or text (${route})`, async t => {
  const baselines = new Map<string, {display: PdfDisplayList; streams: Uint8Array[]}>();
  for (const sample of reference.cases) await t.test(sample.file, async () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-picture-padding/odt-picture-padding-${sample.file}`, import.meta.url)));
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
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      const streams = [...pdf.cos.objects.values()].flatMap(({value}) => {
        if (value.kind !== "stream") return [];
        const subtype = dictGet(value.dict, "Subtype");
        return subtype?.kind === "name" && subtype.decoded === "Image" ? [value.rawBytes] : [];
      });
      const kind = sample.file.split("-")[0]!;
      if (sample.file.includes("baseline")) baselines.set(kind, {display, streams});
      const baseline = baselines.get(kind)!;
      assert.deepEqual(display.glyphs, baseline.display.glyphs, "text positions and paint");
      assert.deepEqual(streams, baseline.streams, "encoded image bytes");
      assert.equal(display.images.length, 1);
      const image = display.images[0]!, plain = baseline.display.images[0]!;
      assert.deepEqual(image.decodedRgba, plain.decodedRgba, "decoded source pixels");
      assert.deepEqual([image.width, image.height], [24, 12]);
      const bounds = (matrix: readonly number[]) => [matrix[4]!, page.height - matrix[5]! - matrix[3]!, matrix[4]! + matrix[0]!, page.height - matrix[5]!];
      const before = bounds(plain.matrix), after = bounds(image.matrix);
      for (let i = 0; i < 4; i++) assert.ok(Math.abs(after[i]! - before[i]! - sample.inset[i]!) < 0.002,
        `edge ${i}: inset ${after[i]! - before[i]!}, expected ${sample.inset[i]}`);
      if (!sample.file.includes("border1")) assert.equal(display.paths.length, 0);
    } finally {await fs.destroy();}
  });
});

// Table pictures use the retained renderer; both renderers support body frames.
for (const [route, placement] of [["async", "standalone"], ["async", "page"], ["async", "table"], ["sync", "standalone"], ["sync", "page"]] as const)
it(`composes inherited padding, borders and crop per ${placement} frame (${route})`, async () => {
  const frame = (style: string) => `<draw:frame draw:style-name="${style}" text:anchor-type="${placement === "page" ? "page" : "as-char"}" svg:x="54pt" svg:y="72pt" svg:width="72pt" svg:height="36pt"><draw:image xlink:href="picture.png"/></draw:frame>`;
  const paragraphs = ["Padded", "Cropped", "Plain"].map(style => `<text:p>${frame(style)}</text:p>`).join("");
  const input = createStoredZipArchive({
    "content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:style="style" xmlns:draw="draw" xmlns:text="text" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:table="table" xmlns:fo="fo"><office:automatic-styles>
      <style:default-style style:family="graphic"><style:graphic-properties fo:padding="2pt"/></style:default-style>
      <style:style style:name="Parent" style:family="graphic"><style:graphic-properties fo:padding="3pt" fo:border="1pt solid #ff0000"/></style:style>
      <style:style style:name="Padded" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties fo:padding-left="0pt"/></style:style>
      <style:style style:name="Cropped" style:family="graphic"><style:graphic-properties fo:clip="rect(0pt 3pt 0pt 0pt)"/></style:style>
      </office:automatic-styles><office:body><office:text>${placement === "table" ? `<table:table><table:table-row><table:table-cell>${paragraphs}</table:table-cell></table:table-row></table:table>` : paragraphs}</office:text></office:body></office:document-content>`),
    "picture.png": encodePng({width: 24, height: 12, data: Uint8Array.from({length: 24 * 12 * 4}, (_, i) => [225, 35, 45, 128][i % 4]!)})
  });
  const files = new Map([["/doc.odt", input]]), args = ["--convert-to", "pdf", "/doc.odt"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.images.length, 3);
  const [padded, cropped, plain] = display.images;
  for (const [image, expected] of [[padded!, [67, 0, 0, 28]], [plain!, [68, 0, 0, 32]]] as const)
    for (const [index, value] of expected.entries()) assert.ok(Math.abs(image.matrix[index]! - value) < 0.001);
  assert.ok(Math.abs(cropped!.matrix[0]! - 68 * 6 / 5) < 0.001);
  assert.ok(Math.abs(cropped!.matrix[3]! - 32) < 0.001);
  const clip = cropped!.clipRect!;
  assert.ok(Math.abs(clip[2]! - clip[0]! - 68) < 0.001);
  assert.ok(Math.abs(clip[3]! - clip[1]! - 32) < 0.001);
  assert.deepEqual(padded!.decodedRgba, plain!.decodedRgba);
  assert.deepEqual(cropped!.decodedRgba, plain!.decodedRgba);
  assert.equal(display.paths.length, 4, "padding adds no border paint");
});
