import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { docxShading } from "./docx-shading.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(shading: string, repeated = false, selected = 0, styles = "") {
  const rows = Array.from({length: repeated ? 5 : 2}, (_, row) => `<w:tr><w:trPr><w:trHeight w:val="440" w:hRule="exact"/>${repeated && row === 0 ? "<w:tblHeader/>" : ""}</w:trPr>${[0, 1].map(column => `<w:tc><w:tcPr>${row * 2 + column === selected ? shading : ""}</w:tcPr><w:p><w:r><w:t>${row === 0 ? ["Target", "Neighbor"][column] : ["Below", "Other"][column]}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("");
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblStyle w:val="Grid"/></w:tblPr>${rows}</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr>${repeated ? '<w:pgSz w:w="12240" w:h="4800"/>' : ""}<w:pgMar w:left="1080" w:right="1080" w:top="1220" w:bottom="1440"/></w:sectPr></w:body></w:document>`), "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)});
}
const red = '<w:shd w:val="clear" w:fill="FF0000" w:color="auto"/>';

it("keeps nil automatic backdrop, theme, paragraph and run shading separate from cell inheritance", () => {
  for (const foreground of [undefined, "auto", "FF0000", "0000FF"]) {
    assert.equal(docxShading("nil", "auto", foreground, false, "cell", "00FFFF", "D9D9D9"), "D9D9D9");
    assert.equal(docxShading("nil", undefined, foreground, true, "cell", "00FFFF"), undefined);
    assert.equal(docxShading("nil", undefined, foreground, false, "paragraph", "00FFFF"), undefined);
    assert.equal(docxShading("nil", undefined, foreground, false, "run", "00FFFF"), undefined);
  }
});

for (const mode of ["sync", "async", "file", "command"] as const) {
  // The authored 1220-twip top margin places every route at 792 - 61 pt.
  const top = 731;
  async function convert(input: Uint8Array, format = "pdf") {
    const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/doc.docx", input], [`/doc.${format}`, previous]]);
    const fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", format, "/doc.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    const output = (mode === "command" || mode === "file") ? await readFuseFile(fs, `/doc.${format}`) : files.get(`/doc.${format}`)!;
    assert.deepEqual((mode === "command" || mode === "file") ? await readFuseFile(fs, "/doc.docx") : files.get("/doc.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", `doc.${format}`]);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  }

  for (const repeated of [false, true])
  it(`leaves unshaded table rows unpainted (${mode}, repeated=${repeated})`, async () => {
    const result = await convert(document("", repeated));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, repeated ? 2 : 1);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList();
      assert.deepEqual(display.paths.filter(path => path.fillColor), [], "no source shading means no PDF fill");
      assert.ok(display.glyphs.map(glyph => glyph.unicode).join("").startsWith("TargetNeighbor"));
      assert.equal(display.paths.filter(path => path.strokeColor).length, 0, "no source borders means no PDF strokes");
    }
  });

  it(`inherits table cell shading and preserves a direct white reset (${mode})`, async () => {
    const styles = `<w:style w:type="table" w:styleId="Base"><w:tcPr>${red}</w:tcPr></w:style><w:style w:type="table" w:styleId="Grid"><w:basedOn w:val="Base"/></w:style>`;
    const result = await convert(document('<w:shd w:fill="FFFFFF"/>', false, 0, styles));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const fills = display.paths.filter(path => path.fillColor);
    assert.deepEqual(fills.map(path => path.fillColor), [{r: 1, g: 1, b: 1}, ...Array.from({length: 3}, () => ({r: 1, g: 0, b: 0}))]);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "TargetNeighborBelowOtherAfter");
  });

  for (const shading of [red, '<w:shd w:val="nil" w:fill="FF0000"/>', '<w:shd w:val="solid" w:color="FF0000" w:fill="00FF00"/>'])
  it(`paints direct cell shading behind text within only the selected cell (${mode}, ${shading})`, async () => {
    const control = await convert(document("")), actual = await convert(document(shading));
    assert.equal(control.exitCode, 0, control.stderr);
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(actual.stderr, "");
    const baseline = PdfDocument.load(control.output).getPage(0).evaluateDisplayList();
    const display = PdfDocument.load(actual.output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "TargetNeighborBelowOtherAfter");
    assert.deepEqual(display.glyphs, baseline.glyphs.map((glyph, index) => index < 6 ? {...glyph, color: {r: 1, g: 1, b: 1}, outline: glyph.outline && {...glyph.outline, fillColor: {r: 1, g: 1, b: 1}}} : glyph), "only automatic text in the dark cell changes to white");
    const fills = display.paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 0 && path.fillColor.b === 0);
    assert.equal(fills.length, 1, "selected cell has one red background");
    assert.deepEqual(fills[0]!.segments, [{kind: "rect", x: 54, y: top - 22, width: 252, height: 22}]);
    assert.equal(baseline.paths.some(path => path.fillColor?.r === 1 && path.fillColor.g === 0), false);
    assert.deepEqual(display.paths.filter(path => path !== fills[0]), baseline.paths, "neighboring cells and borders are unchanged");
    const paint = display.operations!.findIndex(op => op.kind === "path" && op.value === fills[0]);
    assert.ok(display.operations!.slice(paint + 1).some(op => op.kind === "glyph" && op.value.unicode === "T"), "fill precedes retained cell text");
  });

  for (const [fill, color] of [["FFFFFF", {r: 1, g: 1, b: 1}], ["000000", {r: 0, g: 0, b: 0}], ["1234ab", {r: 18 / 255, g: 52 / 255, b: 171 / 255}]] as const)
  it(`preserves RGB ${fill} in a non-header cell (${mode})`, async () => {
    const result = await convert(document(`<w:shd w:fill="${fill}"/>`, false, 3));
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const background = display.paths.find(path => path.segments.some(segment => segment.kind === "rect" && segment.x === 306 && segment.y === top - 44));
    assert.ok(background?.fillColor);
    for (const channel of ["r", "g", "b"] as const) assert.ok(Math.abs(background.fillColor[channel] - color[channel]) < 0.00001);
    assert.deepEqual(background.segments, [{kind: "rect", x: 306, y: top - 44, width: 252, height: 22}]);
    assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "TargetNeighborBelowOtherAfter");
  });

  // Recorded LibreOffice WASM 2.7.2 controls: nil and clear preserve the same RGB and automatic white text.
  for (const format of mode === "sync" ? ["pdf"] : ["pdf", "odt"]) for (const styled of [false, true])
  for (const [fill, foreground] of [["FF0000", ""], ["0000FF", ' w:color="auto"']])
  it(`preserves explicit nil fill ${fill} in an interior row (${mode}, ${format}, styled=${styled})`, async () => {
    const styles = styled ? '<w:style w:type="table" w:styleId="Grid"><w:tcPr><w:shd w:val="clear" w:fill="D9D9D9"/></w:tcPr></w:style>' : "";
    const actual = await convert(document(`<w:shd w:val="nil" w:fill="${fill}"${foreground}/>`, true, 3, styles), format);
    const control = await convert(document(`<w:shd w:val="clear" w:fill="${fill}"${foreground}/>`, true, 3, styles), format);
    assert.equal(actual.exitCode, 0, actual.stderr);
    assert.equal(control.exitCode, 0, control.stderr);
    if (format === "odt") {
      const content = readZipArchiveEntries(actual.output).get("content.xml");
      assert.deepEqual(content, readZipArchiveEntries(control.output).get("content.xml"));
      assert.ok(new TextDecoder().decode(content).toUpperCase().includes(`#${fill}`));
    } else {
      const pdf = PdfDocument.load(actual.output), baseline = PdfDocument.load(control.output);
      assert.equal(pdf.pageCount, baseline.pageCount);
      for (let page = 0; page < pdf.pageCount; page++)
        assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), baseline.getPage(page).evaluateDisplayList(), "cell fills, neighbors, text and geometry match clear");
      const display = pdf.getPage(0).evaluateDisplayList();
      const target = display.paths.filter(path => fill === "FF0000" ? path.fillColor?.r === 1 && path.fillColor.g === 0 : path.fillColor?.b === 1 && path.fillColor.r === 0);
      assert.equal(target.length, 1);
      const bounds = target[0]!.segments[0]!;
      assert.equal(bounds.kind, "rect");
      if (bounds.kind === "rect") {
        assert.equal(bounds.x, 306);
        assert.ok(Math.abs(bounds.y - (240 - 61 - 44)) < 0.02);
        assert.equal(bounds.width, 252);
        assert.equal(bounds.height, 22);
      }
    }
  });

  // Recorded LibreOffice WASM 2.7.2: foreground-only nil equals bare nil in each style.
  for (const format of mode === "sync" ? ["pdf"] : ["pdf", "odt"])
  for (const style of ["none", "base", "conditional"])
  it(`retains inherited nil background regardless of foreground (${mode}, ${format}, ${style})`, async () => {
    const properties = '<w:tcPr><w:shd w:val="clear" w:fill="00FFFF"/></w:tcPr>';
    const styles = style === "none" ? "" : `<w:style w:type="table" w:styleId="Grid">${style === "base" ? properties : `<w:tblPr><w:tblLook w:firstRow="1"/></w:tblPr><w:tblStylePr w:type="firstRow">${properties}</w:tblStylePr>`}</w:style>`;
    const control = await convert(document('<w:shd w:val="nil"/>', false, 0, styles), format);
    assert.equal(control.exitCode, 0, control.stderr);
    if (format === "pdf") {
      const fills = PdfDocument.load(control.output).getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor);
      assert.equal(fills.length, style === "none" ? 0 : style === "base" ? 4 : 2);
      for (const path of fills) assert.deepEqual(path.fillColor, {r: 0, g: 1, b: 1});
    } else {
      assert.equal(new TextDecoder().decode(readZipArchiveEntries(control.output).get("content.xml")).toLowerCase().includes("#00ffff"), style !== "none");
    }
    for (const foreground of ["auto", "FF0000", "0000FF"]) {
      const actual = await convert(document(`<w:shd w:val="nil" w:color="${foreground}"/>`, false, 0, styles), format);
      assert.equal(actual.exitCode, 0, actual.stderr);
      if (format === "odt") assert.deepEqual(readZipArchiveEntries(actual.output).get("content.xml"), readZipArchiveEntries(control.output).get("content.xml"));
      else assert.deepEqual(PdfDocument.load(actual.output).getPage(0).evaluateDisplayList(), PdfDocument.load(control.output).getPage(0).evaluateDisplayList(), "foreground preserves all cell paint, text and geometry");
    }
  });

  // Recorded LibreOffice WASM 2.7.2: nil/auto and clear/auto expose the same table layer.
  for (const [backdrop, conditional] of [[undefined, false], [undefined, true], ["D9D9D9", false], ["D9D9D9", true], ["0000FF", true]] as const)
  it(`reveals table backdrop through nil automatic shading (${mode}, ${backdrop}, conditional=${conditional})`, async () => {
    const styles = `<w:style w:type="table" w:styleId="Grid"><w:tblPr><w:tblLook w:firstRow="1"/></w:tblPr>${backdrop ? `<w:tcPr><w:shd w:val="clear" w:fill="${backdrop}"/></w:tcPr>` : ""}${conditional ? '<w:tblStylePr w:type="firstRow"><w:tcPr><w:shd w:val="clear" w:fill="00FFFF"/></w:tcPr></w:tblStylePr>' : ""}</w:style>`;
    const displays = [];
    for (const shading of ['<w:shd w:val="nil" w:fill="auto"/>', '<w:shd w:val="clear" w:fill="auto"/>', "", '<w:shd w:val="clear" w:fill="FFFFFF"/>']) {
      const result = await convert(document(shading, false, 0, styles));
      assert.equal(result.exitCode, 0, result.stderr);
      const pdf = PdfDocument.load(result.output);
      assert.equal(pdf.pageCount, 1);
      displays.push(pdf.getPage(0).evaluateDisplayList());
    }
    const [actual, clear, absent, white] = displays;
    assert.deepEqual(actual, clear, "nil/auto matches clear/auto paint, automatic foreground and geometry");
    const fill = backdrop === "0000FF" ? {r: 0, g: 0, b: 1} : backdrop ? {r: 0.85098, g: 0.85098, b: 0.85098} : undefined;
    for (const [display, expected] of [[actual!, fill], [absent!, conditional ? {r: 0, g: 1, b: 1} : fill], [white!, {r: 1, g: 1, b: 1}]] as const) {
      const target = display.paths.find(path => path.segments.some(segment => segment.kind === "rect" && segment.x === 54 && segment.y === top - 22));
      assert.deepEqual(target?.fillColor && Object.values(target.fillColor).map(value => Math.round(value * 255)), expected && Object.values(expected).map(value => Math.round(value * 255)));
      assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "TargetNeighborBelowOtherAfter");
    }
    assert.deepEqual(actual!.glyphs.slice(0, 6).map(glyph => glyph.color), Array.from({length: 6}, () => backdrop === "0000FF" ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0}));
    assert.deepEqual(actual!.glyphs.slice(6), absent!.glyphs.slice(6), "neighbor text is unchanged");
    const neighbors = (display: typeof actual) => display!.paths.filter(path => !path.segments.some(segment => segment.kind === "rect" && segment.x === 54 && segment.y === top - 22));
    assert.deepEqual(neighbors(actual), neighbors(absent), "neighbor backgrounds are unchanged");
  });

  it(`repeats shaded table headers on each page (${mode})`, async () => {
    const result = await convert(document(red, true));
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.equal(pdf.pageCount, 2);
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList();
      assert.ok(display.glyphs.map(glyph => glyph.unicode).join("").startsWith("TargetNeighbor"));
      assert.equal(display.paths.filter(path => path.fillColor?.r === 1 && path.fillColor.g === 0).length, 1);
    }
  });

  for (const shading of ['<w:shd w:val="nil"/>', '<w:shd w:val="nil" w:fill="auto"/>', '<w:shd w:val="clear" w:fill="auto"/>'])
  it(`keeps absent cell shading unpainted (${mode}, ${shading})`, async () => {
    const control = await convert(document("")), result = await convert(document(shading));
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(PdfDocument.load(result.output).getPage(0).evaluateDisplayList(), PdfDocument.load(control.output).getPage(0).evaluateDisplayList());
  });

  for (const shading of ['<w:shd w:val="nil" w:fill=""/>', '<w:shd w:val="clear" w:fill="invalid"/>', '<w:shd w:val="clear" w:themeFill="accent1"/>', '<w:shd w:val="diagStripe" w:fill="FF0000"/>'])
  it(`rejects unsupported cell shading atomically (${mode}, ${shading})`, async () => {
    const result = await convert(document(shading));
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("DOCX cell shading"), result.stderr);
  });
}

for (const format of ["pdf", "odt"])
for (const shading of ['<w:shd w:val="nil" w:fill="FF0000"/>', '<w:shd w:val="nil" w:color="FF0000"/>', '<w:shd w:val="nil" w:fill="auto"/>'])
for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves shaded source and existing output on ${failure} (${format}, ${shading})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(shading, false, 0, `<w:style w:type="table" w:styleId="Grid"><w:tcPr>${red}</w:tcPr></w:style>`), previous = encode("previous PDF"), reason = new Error("cancel shaded PDF");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, `/doc.${format}`, previous);
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", format, "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, `/doc.${format}`), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", `doc.${format}`]);
});
