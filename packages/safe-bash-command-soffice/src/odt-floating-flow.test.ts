import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, encodePng} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";
import reference from "./fixtures/odt-floating-flow/reference.json" with {type: "json"};

function fixture(file: string) {
  const directory = file.endsWith("-page2.odt") ? "odt-floating-flow" : "odt-docx-page-picture";
  return new Uint8Array(readFileSync(new URL(`./fixtures/${directory}/${file}`, import.meta.url)));
}

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"]),
      stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
  } finally {await fs.destroy();}
}

for (const kind of ["png", "jpeg"]) it(`keeps floating ${kind} pictures out of paragraph text flow`, async () => {
  const control = await convert(fixture(`${kind}-no-picture.odt`));
  for (const expected of reference.cases.filter(row => row.file.startsWith(kind))) {
    const input = fixture(expected.file);
    assert.equal(createHash("sha256").update(input).digest("hex"), expected.inputSha256);
    const pdf = await convert(input);
    assert.equal(pdf.pageCount, expected.pages);
    let images = 0;
    for (let index = 0; index < pdf.pageCount; index++) {
      const page = pdf.getPage(index), actual = page.evaluateDisplayList(), baseline = control.getPage(index).evaluateDisplayList();
      assert.equal(actual.glyphs.map(g => g.unicode).join("").replaceAll(" ", ""), expected.text[index]!.replaceAll(" ", ""));
      if (!expected.file.includes("page-alone")) {
        assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY]),
          baseline.glyphs.map(g => [g.unicode, g.matrix[4], g.baselineY + expected.baselineDelta]), `${expected.file}: same text layout as no picture`);
      } else {
        const offset = index === 0 ? baseline.glyphs.findIndex(g => g.unicode === "G") : 0;
        assert.deepEqual(actual.glyphs.filter(g => g.unicode !== " ").map(g => g.baselineY),
          baseline.glyphs.slice(offset).filter(g => g.unicode !== " ").map(g => g.baselineY + expected.baselineDelta));
      }
      for (const image of actual.images) {
        images++;
        assert.deepEqual(image.matrix, [72, 0, 0, 36, expected.x, page.height - expected.y! - 36]);
        assert.equal(image.width, 24);
        assert.equal(image.height, 12);
      }
    }
    assert.equal(images, 1);
  }
});

it("preserves wrapping, spans, paragraph margins and inline pictures around multiple floating pictures", async () => {
  const displays = [];
  for (const floating of [false, true]) {
    const frame = (anchor: string) => `<draw:frame text:anchor-type="${anchor}" svg:x="144pt" svg:y="180pt" svg:width="24pt" svg:height="12pt"><draw:image xlink:href="image.png"/></draw:frame>`;
    const picture = floating ? frame("page") : "";
    const input = createStoredZipArchive({
      "content.xml": new TextEncoder().encode(`<office xmlns:text="text" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink" xmlns:style="style" xmlns:fo="fo">
        <style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="7pt" fo:margin-bottom="9pt" fo:margin-right="330pt" fo:text-indent="13pt"/><style:text-properties fo:font-size="18pt"/></style:style>
        <style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
        <text:p>Before</text:p><text:p text:style-name="P">Alpha<text:span text:style-name="Bold">${picture} Gamma</text:span> Delta ${frame("as-char")}${picture} Epsilon Zeta</text:p><text:p>After</text:p></office>`),
      "image.png": encodePng({width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255)})
    });
    const pdf = await convert(input);
    assert.equal(pdf.pageCount, 1);
    displays.push(pdf.getPage(0).evaluateDisplayList());
  }
  const [control, actual] = displays;
  assert.deepEqual(actual!.glyphs.map(g => [g.unicode, g.matrix, g.baselineY]), control!.glyphs.map(g => [g.unicode, g.matrix, g.baselineY]));
  assert.equal(actual!.images.length, 3);
  assert.deepEqual(actual!.images[0]!.matrix, control!.images[0]!.matrix, "inline picture keeps its text position");
  assert.deepEqual(actual!.images.slice(1).map(image => image.matrix), [[24, 0, 0, 12, 144, 600], [24, 0, 0, 12, 144, 600]], "foreground pictures paint after the inline picture");
});
