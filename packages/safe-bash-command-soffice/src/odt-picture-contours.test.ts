import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument, dictGet} from "@poe-code/pdf-ast";
import {decodePngImage} from "@poe-code/image-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli} from "./index.js";
import reference from "./fixtures/odt-picture-contours.json" with {type: "json"};

const inputs = readZipArchiveEntries(new Uint8Array(await readFile(new URL("./fixtures/odt-docx-picture-contours/inputs.zip", import.meta.url))));

for (const expected of reference.cases) it(`wraps around the original ODT picture contour (${expected.file})`, async () => {
  const input = inputs.get(expected.file)!;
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
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    const output = await readFuseFile(backing, "/output/input.pdf");
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    const rows: {baseline: number; segments: {x: number; text: string}[]}[] = [];
    let previousX = -Infinity;
    for (const glyph of display.glyphs) {
      if (rows.at(-1)?.baseline !== glyph.baselineY) {
        rows.push({baseline: glyph.baselineY, segments: []});
        previousX = -Infinity;
      }
      const segments = rows.at(-1)!.segments;
      if (glyph.matrix[4] - previousX > 30) segments.push({x: glyph.matrix[4], text: ""});
      segments.at(-1)!.text += glyph.unicode;
      previousX = glyph.matrix[4];
    }
    assert.deepEqual(rows.map(row => row.segments.map(segment => segment.text.trim())), expected.rows.map(row => row.segments.map(segment => segment.text)));
    for (const [index, row] of rows.entries()) {
      const recorded = expected.rows[index]!;
      assert.ok(Math.abs(rows[0]!.baseline - row.baseline - recorded.shift) < 0.001, `row ${index} vertical continuation`);
      for (const [i, segment] of row.segments.entries())
        assert.ok(Math.abs(segment.x - rows[0]!.segments[0]!.x - (recorded.segments[i]!.x - 54.1)) < 0.051, `row ${index} segment ${i}: ${segment.x} vs ${recorded.segments[i]!.x}`);
    }
    assert.equal(display.images.length, 1);
    assert.deepEqual(display.images[0]!.matrix.map(value => Math.round(value)), [144, 0, 0, 108, 216, 636]);
    const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("Pictures/"))![1];
    if (expected.file.includes("jpeg")) {
      const stream = [...pdf.cos.objects.values()].map(object => object.value).find(value => {
        if (value.kind !== "stream") return false;
        const filter = dictGet(value.dict, "Filter");
        return filter?.kind === "name" && filter.decoded === "DCTDecode";
      });
      assert.ok(stream?.kind === "stream");
      assert.deepEqual(stream.rawBytes, media);
    } else assert.deepEqual(display.images[0]!.decodedRgba, decodePngImage(media).data, "retain original PNG pixels and alpha");
    if (expected.file === "odt-picture-contour-alpha-png-notch-full.odt") {
      const files = new Map([["/input.odt", input]]);
      const sdk = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], files);
      assert.equal(sdk.exitCode, 0, sdk.stderr);
      assert.deepEqual(files.get("/input.pdf"), output);
      assert.deepEqual(files.get("/input.odt"), input);
    }
  } finally { await backing.destroy(); }
});

it("resolves inherited contour styles and rejects unbounded geometry through the SDK", async () => {
  const media = [...readZipArchiveEntries(inputs.get("odt-picture-contours-png-triangle-outside.odt")!)].find(([name]) => name.startsWith("Pictures/"))![1];
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:fo="fo"';
  const encode = (value: string) => new TextEncoder().encode(value);
  for (const [name, defaults, parent, own, geometry, right] of [
    ["default contour", "true", "", "", 'draw:points="0,0 1200,0 1200,1200 0,1200"', 288],
    ["inherited contour", "false", "true", "", 'svg:d="m0 0 1200 0 0 1200 -1200 0z"', 288],
    ["disabled override", "true", "true", "false", 'svg:d="invalid"', 360],
    ["nonfinite", "true", "", "", 'svg:d="M0 0 L1e999 0 L0 1200Z"', 0],
    ["too many vertices", "true", "", "", `draw:points="${"0,0 ".repeat(513)}"`, 0]
  ] as const) {
    const input = createStoredZipArchive({
      "styles.xml": encode(`<office ${ns}><style:default-style style:family="graphic"><style:graphic-properties style:wrap="parallel" style:wrap-contour-mode="outside" style:wrap-contour="${defaults}"/></style:default-style><style:style style:name="Base" style:family="graphic"><style:graphic-properties${parent ? ` style:wrap-contour="${parent}"` : ""}/></style:style><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="36pt"/></style:page-layout><style:master-page style:name="Standard" style:page-layout-name="Page"/></office>`),
      "content.xml": encode(`<office ${ns}><style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties${own ? ` style:wrap-contour="${own}"` : ""}/></style:style><style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:style><text:p text:style-name="P"><draw:frame draw:style-name="Picture" text:anchor-type="page" svg:width="144pt" svg:height="108pt" svg:x="216pt" svg:y="48pt"><draw:image xlink:href="image.png"/><draw:contour-${geometry.includes("draw:points") ? "polygon" : "path"} svg:width="24px" svg:height="12px" svg:viewBox="0 0 2400 1200" ${geometry}/></draw:frame>${Array.from({length: 24}, (_, i) => `A${String(i + 1).padStart(2, "0")}`).join(" ")}</text:p></office>`),
      "image.png": media
    });
    const files = new Map([["/input.odt", input]]);
    const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], files);
    assert.deepEqual(files.get("/input.odt"), input, name);
    if (!right) {
      assert.equal(result.exitCode, 1, name);
      assert.ok(result.stderr.includes("contour"), result.stderr);
      assert.equal(files.has("/input.pdf"), false, name);
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
      assert.ok(Math.abs(glyphs.find(glyph => glyph.matrix[4] >= 216)!.matrix[4] - glyphs[0]!.matrix[4] - (right - 36)) < 0.001, name);
    }
  }
});

it("resolves default, inherited and overridden full wrapping through the SDK", async () => {
  const media = [...readZipArchiveEntries(inputs.get("odt-picture-contour-alpha-png-notch-full.odt")!)].find(([name]) => name.startsWith("Pictures/"))![1];
  const ns = 'xmlns:office="office" xmlns:style="style" xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:fo="fo"';
  const encode = (value: string) => new TextEncoder().encode(value);
  const labels = (prefix: string, count: number) => Array.from({length: count}, (_, i) => `${prefix}${String(i + 1).padStart(2, "0")}`).join(" ");
  for (const [defaults, parent, own, full] of [
    ["full", "", "", true],
    ["outside", "full", "", true],
    ["full", "outside", "", false],
    ["outside", "full", "outside", false],
    ["full", "outside", "full", true]
  ] as const) {
    const input = createStoredZipArchive({
      "styles.xml": encode(`<office ${ns}><style:default-style style:family="graphic"><style:graphic-properties style:wrap="parallel" style:wrap-contour="true" style:wrap-contour-mode="${defaults}"/></style:default-style><style:style style:name="Base" style:family="graphic"><style:graphic-properties${parent ? ` style:wrap-contour-mode="${parent}"` : ""}/></style:style><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin-left="54pt" fo:margin-right="54pt" fo:margin-top="36pt" fo:margin-bottom="36pt"/></style:page-layout><style:master-page style:name="Standard" style:page-layout-name="Page"/></office>`),
      "content.xml": encode(`<office ${ns}><style:style style:name="Picture" style:family="graphic" style:parent-style-name="Base"><style:graphic-properties${own ? ` style:wrap-contour-mode="${own}"` : ""}/></style:style><style:style style:name="P" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:style><text:p text:style-name="P"><draw:frame draw:style-name="Picture" text:anchor-type="page" svg:width="144pt" svg:height="108pt" svg:x="216pt" svg:y="48pt"><draw:image xlink:href="image.png"/><draw:contour-polygon svg:width="24px" svg:height="12px" svg:viewBox="0 0 2400 1200" draw:points="0,0 2400,0 2400,1200 2000,1200 2000,400 400,400 400,1200 0,1200 0,0"/></draw:frame>${labels("A", 48)}</text:p><text:p text:style-name="P">${labels("B", 24)}</text:p></office>`),
      "image.png": media
    });
    const files = new Map([["/input.odt", input]]);
    const result = await runSofficeCli(["--convert-to", 'pdf:writer_pdf_Export:{"UseLosslessCompression":true}', "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode.trim()).join(""), (labels("A", 48) + labels("B", 24)).replaceAll(" ", ""));
    const inside = glyphs.filter(glyph => glyph.unicode.trim()).slice(0, 48 * 3).filter(glyph => glyph.matrix[4] > 216 && glyph.matrix[4] < 360);
    assert.equal(inside.map(glyph => glyph.unicode).join(""), full ? "A32A33A43A44" : "", `${defaults}/${parent}/${own}`);
  }
});
