import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, dictGet, type PdfDisplayList} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-picture-layer/reference.json" with {type: "json"};

for (const kind of ["png", "jpeg"]) it(`paints recorded ODT ${kind} layers independently of source order`, async () => {
  let control: PdfDisplayList | undefined;
  for (const expected of reference.cases.filter(value => value.file.includes(kind))) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-docx-picture-layer/${expected.file}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
    const backing = createMemoryFuseFileSystem();
    const fs = {...backing,
      async read(...args: Parameters<typeof backing.read>) { assert.ok(args[3] <= 16384); return backing.read(...args); },
      async write(...args: Parameters<NonNullable<typeof backing.write>>) { assert.ok(args[3].length <= 16384); return backing.write!(...args); }
    };
    try {
      await writeFuseFile(backing, "/input.odt", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
      const pdf = PdfDocument.load(await readFuseFile(backing, "/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), display = page.evaluateDisplayList();
      assert.equal(display.images.length, 1);
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""),
        [...Array.from({length: 48}, (_, i) => `A${String(i + 1).padStart(2, "0")}`), ...Array.from({length: 24}, (_, i) => `B${String(i + 1).padStart(2, "0")}`)].join(""));
      const operations = display.operations!;
      assert.equal(expected.imageBeforeText ? operations[0]?.kind : operations.at(-1)?.kind, "image", expected.file);
      const image = display.images[0]!;
      const bounds = [image.matrix[4], page.height - image.matrix[5] - image.matrix[3], image.matrix[4] + image.matrix[0], page.height - image.matrix[5]];
      for (const [i, value] of expected.bounds.entries()) assert.ok(Math.abs(bounds[i]! - value) < 0.06);
      if (kind === "png") assert.equal(createHash("sha256").update(image.decodedRgba!.filter((_, i) => i % 4 !== 3)).digest("hex"), expected.pixelsSHA256);
      else {
        const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
        const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
          if (value.kind !== "stream") return false;
          const filter = dictGet(value.dict, "Filter");
          return filter?.kind === "name" && filter.decoded === "DCTDecode";
        });
        assert.ok(stream?.kind === "stream");
        assert.deepEqual(stream.rawBytes, media);
      }
      if (control) {
        assert.deepEqual(display.glyphs, control.glyphs, "layer and source order preserve text placement");
        assert.deepEqual(image.matrix, control.images[0]!.matrix);
        assert.deepEqual(image.decodedRgba, control.images[0]!.decodedRgba);
      }
      control ??= display;
    } finally { await backing.destroy(); }
  }
});

it("keeps inherited picture layers on their page through the SDK with bounded tagged output", async t => {
  const source = await readFile(new URL("./fixtures/odt-docx-picture-layer/odt-picture-wrap-png-through-back.odt", import.meta.url));
  const image = [...readZipArchiveEntries(source)].find(([name]) => name.startsWith("Pictures/"))![1];
  const frame = (style: string, page: number, x: number) => `<draw:frame draw:style-name="${style}" text:anchor-type="page"${page ? ` text:anchor-page-number="${page}"` : ""} svg:x="${x}pt" svg:y="48pt" svg:width="72pt" svg:height="72pt"><draw:image xlink:href="image.png"/></draw:frame>`;
  const namespaces = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:fo="fo"';
  const input = createStoredZipArchive({
    "styles.xml": new TextEncoder().encode(`<office:document-styles ${namespaces}><office:styles>
      <style:default-style style:family="graphic"><style:graphic-properties style:wrap="run-through" style:run-through="background"/></style:default-style>
      <style:style style:name="Base" style:family="graphic"><style:graphic-properties style:run-through="foreground"/></style:style>
      </office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt" fo:background-color="#ffff00"/></style:page-layout></office:automatic-styles>
      <office:master-styles><style:master-page style:name="Default" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`),
    "content.xml": new TextEncoder().encode(`<office:document-content ${namespaces}><office:automatic-styles>
      <style:style style:name="Back" style:family="graphic"/>
      <style:style style:name="Front" style:family="graphic" style:parent-style-name="Base"/>
      <style:style style:name="Override" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties style:run-through="background"/></style:style>
      <style:style style:name="Wrap" style:family="graphic"><style:graphic-properties style:wrap="parallel"/></style:style>
      <style:style style:name="Break" style:family="paragraph"><style:paragraph-properties fo:break-before="page"/></style:style>
      </office:automatic-styles><office:body><office:text>
      <text:p>${frame("Front", 1, 72)}First${frame("Back", 2, 144)}</text:p>
      <text:p text:style-name="Break">Second</text:p>
      <text:p>${frame("Back", 1, 216)}${frame("Override", 1, 288)}${frame("Front", 0, 360)}${frame("Back", 0, 432)}${frame("Wrap", 2, 504)}After</text:p>
      </office:text></office:body></office:document-content>`),
    "image.png": image
  });
  const write = PagedStorage.prototype.write;
  let largestWrite = 0;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    largestWrite = Math.max(largestWrite, bytes.length);
    await write.call(this, position, bytes);
  });
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseTaggedPDF":{"value":true}}', "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(pdf.pageCount, 2);
  const figures = [...pdf.cos.objects.values()].filter(({value}) => {
    if (value.kind !== "dict") return false;
    const role = dictGet(value, "S");
    return role?.kind === "name" && role.decoded === "Figure";
  });
  assert.equal(figures.length, 7, "every picture retains its tagged figure");
  for (let i = 0; i < 2; i++) {
    const page = pdf.getPage(i), display = page.evaluateDisplayList();
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), i === 0 ? "First" : "SecondAfter");
    const operations = display.operations!;
    assert.equal(operations[0]?.kind, "path", "page fill stays below background pictures");
    const kinds = operations.map(op => op.kind), firstText = kinds.indexOf("glyph"), lastText = kinds.lastIndexOf("glyph");
    assert.deepEqual(operations.slice(0, firstText).filter(op => op.kind === "image").map(op => op.value.matrix[4]), i === 0 ? [216, 288] : [432, 144]);
    assert.deepEqual(operations.slice(lastText + 1).filter(op => op.kind === "image").map(op => op.value.matrix[4]), i === 0 ? [72] : [360, 504]);
  }
  assert.ok(largestWrite <= 16384, `largest retained storage write: ${largestWrite}`);
});
