import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const shade = (fill: string) => `<w:shd w:val="clear" w:fill="${fill}"/>`;
const bands = `<w:tblStylePr w:type="band1Horz"><w:tcPr>${shade("FFCC66")}</w:tcPr></w:tblStylePr><w:tblStylePr w:type="band2Horz"><w:tcPr>${shade("99CCFF")}</w:tcPr></w:tblStylePr>`;
const base = `<w:style w:type="table" w:styleId="Base"><w:tcPr>${shade("EEEEEE")}</w:tcPr>${bands}</w:style>`;
const table = (look = 'w:val="0400"', direct = "", count = 4, repeated = false) => `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/><w:tblLook ${look}/></w:tblPr>${Array.from({length: count}, (_, row) => `<w:tr><w:trPr><w:trHeight w:val="600" w:hRule="exact"/>${repeated && row === 0 ? "<w:tblHeader/>" : ""}</w:trPr>${[0, 1].map(column => `<w:tc><w:tcPr>${row === 0 && column === 0 ? direct : ""}</w:tcPr><w:p><w:r><w:t>R${row + 1}C${column + 1}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
const document = (tables: string, styles = `<w:style w:type="table" w:styleId="Grid">${bands}</w:style>`, small = false) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${tables}<w:sectPr>${small ? '<w:pgSz w:w="12240" w:h="4800"/>' : ""}<w:pgMar w:left="1080" w:right="1080" w:top="1220" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
  "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
});
// RGB expectations are recorded from LibreOffice; no native reference process runs in tests.
const alternating = ["FFCC66", "99CCFF", "FFCC66", "99CCFF"];
const scenarios = [
  {name: "enabled", rows: table(), colors: alternating},
  {name: "disabled", rows: table('w:val="0600"'), colors: [undefined, undefined, undefined, undefined]},
  {name: "base fill", rows: table(), styles: base + '<w:style w:type="table" w:styleId="Grid"><w:basedOn w:val="Base"/></w:style>', colors: alternating},
  {name: "direct white", rows: table(undefined, shade("FFFFFF")), colors: alternating, direct: "FFFFFF"},
  {name: "explicit enable", rows: table('w:val="0600" w:noHBand="0"'), colors: alternating},
  {name: "explicit disable", rows: table('w:val="0400" w:noHBand="true"'), colors: [undefined, undefined, undefined, undefined]},
  {name: "disabled base fill", rows: table('w:val="0600"'), styles: base + '<w:style w:type="table" w:styleId="Grid"><w:basedOn w:val="Base"/></w:style>', colors: ["EEEEEE", "EEEEEE", "EEEEEE", "EEEEEE"]},
  {name: "derived band override", rows: table(), styles: base + `<w:style w:type="table" w:styleId="Grid"><w:basedOn w:val="Base"/><w:tblStylePr w:type="band1Horz"><w:tcPr>${shade("123456")}</w:tcPr></w:tblStylePr></w:style>`, colors: ["123456", "99CCFF", "123456", "99CCFF"]},
  {name: "derived nil band", rows: table(), styles: base + '<w:style w:type="table" w:styleId="Grid"><w:basedOn w:val="Base"/><w:tblStylePr w:type="band1Horz"><w:tcPr><w:shd w:val="nil"/></w:tcPr></w:tblStylePr></w:style>', colors: [undefined, "99CCFF", undefined, "99CCFF"]},
  {name: "direct nil", rows: table(undefined, '<w:shd w:val="nil"/>'), colors: alternating},
  {name: "first and last row selectors", rows: table('w:val="0460"'), colors: [undefined, "FFCC66", "99CCFF", undefined]},
  {name: "explicit first-row reset", rows: table('w:val="0420" w:firstRow="0"'), colors: alternating}
];

async function convert(input: Uint8Array, mode: "sync" | "async" | "file" | "command") {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
  const fs = createMemoryFuseFileSystem();
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files) : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const output = mode === "sync" || mode === "async" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
    assert.deepEqual(files.get("/doc.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
  } finally { await fs.destroy(); }
}

function assertFills(display: ReturnType<ReturnType<PdfDocument["getPage"]>["evaluateDisplayList"]>, colors: (string | undefined)[], top = 731) {
  const fills = display.paths.filter(path => path.fillColor);
  assert.equal(fills.length, colors.filter(color => color !== undefined).length);
  let index = 0;
  for (const [cell, color] of colors.entries()) {
    if (color === undefined) continue;
    const fill = fills[index++]!;
    const rgb = Number.parseInt(color, 16);
    for (const [channel, expected] of [["r", rgb >> 16], ["g", rgb >> 8 & 255], ["b", rgb & 255]] as const)
      assert.ok(Math.abs(fill.fillColor![channel] - expected / 255) < 0.00001, `${channel}: ${color}`);
    assert.deepEqual(fill.segments.map(segment => segment.kind === "rect"
      ? {...segment, y: Number(segment.y.toFixed(3)), height: Number(segment.height.toFixed(3))} : segment), [{kind: "rect", x: 54 + cell % 2 * 252, y: Number((top - (Math.floor(cell / 2) + 1) * 30).toFixed(3)), width: 252, height: 30}]);
  }
}

for (const mode of ["sync", "async", "file", "command"] as const) {
  it(`selects horizontal DOCX row fills without moving text (${mode})`, async () => {
    const control = await convert(document(table('w:val="0600"')), mode);
    assert.equal(control.exitCode, 0, control.stderr);
    const baseline = PdfDocument.load(control.output).getPage(0).evaluateDisplayList();
    for (const scenario of scenarios) {
      const result = await convert(document(scenario.rows, scenario.styles), mode);
      assert.equal(result.exitCode, 0, `${scenario.name}: ${result.stderr}`);
      const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      const geometry = (glyph: typeof display.glyphs[number]) => ({...glyph, color: undefined, outline: glyph.outline?.segments});
      assert.deepEqual(display.glyphs.map(geometry), baseline.glyphs.map(geometry), scenario.name);
      const colors = scenario.colors.flatMap(color => [color, color]);
      if (scenario.direct) colors[0] = scenario.direct === "none" ? undefined : scenario.direct;
      assertFills(display, colors);
      for (const [index, glyph] of display.glyphs.entries())
        assert.deepEqual(glyph.color, colors[Math.floor(index / 4)] === "123456" ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0}, `${scenario.name}: text contrast`);
    }
  });

  it(`inherits table look and restarts bands for each table (${mode})`, async () => {
    const styles = `<w:style w:type="table" w:styleId="Grid"><w:tblPr><w:tblLook w:val="0400"/></w:tblPr>${bands}</w:style>`;
    const first = table(undefined, "", 3).replace('<w:tblLook w:val="0400"/>', "");
    const result = await convert(document(first + table(undefined, "", 2), styles), mode);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assertFills(display, ["FFCC66", "99CCFF", "FFCC66", "FFCC66", "99CCFF"].flatMap(color => [color, color]));
  });

  it(`evaluates only selected band shading and preserves output on invalid RGB (${mode})`, async () => {
    const styles = `<w:style w:type="table" w:styleId="Grid"><w:tblStylePr w:type="band1Horz"><w:tcPr>${shade("invalid")}</w:tcPr></w:tblStylePr></w:style>`;
    const disabled = await convert(document(table('w:noHBand="1"'), styles), mode);
    assert.equal(disabled.exitCode, 0, disabled.stderr);
    const active = await convert(document(table(), styles), mode);
    assert.equal(active.exitCode, 1);
    assert.ok(active.stderr.includes("DOCX cell shading"), active.stderr);
  });

  it(`keeps row bands attached to original rows across tables and repeated headers (${mode})`, async () => {
    const first = table(undefined, "", 5, true), second = table('w:val="0600"', "", 2);
    const input = document(first + '<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>' + second, undefined, true);
    const result = await convert(input, mode);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(result.output);
    assert.ok(pdf.pageCount >= 3);
    let paintedPages = 0;
    for (let page = 0; page < pdf.pageCount; page++) {
      const display = pdf.getPage(page).evaluateDisplayList();
      const fills = display.paths.filter(path => path.fillColor);
      if (!fills.length) continue;
      paintedPages++;
      const text = display.glyphs.map(glyph => glyph.unicode).join("");
      assert.ok(text.startsWith("R1C1R1C2"), "header is repeated");
      const colors = Array.from({length: text.length / 4}, (_, cell) => Number(text[cell * 4 + 1]) % 2 ? "FFCC66" : "99CCFF");
      assertFills(display, colors, pdf.getPage(page).height - 61);
    }
    assert.equal(paintedPages, 2);
    assert.deepEqual(pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().paths.filter(path => path.fillColor), []);
  });
}

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves banded source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(table()), previous = encode("previous PDF"), reason = new Error("cancel banded PDF");
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
      ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  } finally { await fs.destroy(); }
});
