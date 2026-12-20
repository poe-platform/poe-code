import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
// Keep these geometry controls independent of implicit document font defaults.
const document = (body: string) => createStoredZipArchive({"word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults></w:styles>'), "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
const routes = ["command", "file", "async", "sync"] as const;
async function convert(input: Uint8Array, route: typeof routes[number]) {
  const original = input.slice(), previous = encode("existing output"), files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]);
  const fs = createMemoryFuseFileSystem();
  for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/doc.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
    : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  const output = route === "command" || route === "file" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
  assert.deepEqual(files.get("/doc.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
  if (result.exitCode) assert.deepEqual(output, previous);
  return {exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr, output};
}

for (const route of routes) {
  if (route === "command") it(`preserves the supplied red underline and black glyphs (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/underline-red.docx", import.meta.url)));
    const result = await convert(input, route);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Underline marker");
    assert.ok(display.glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    assert.ok(display.paths.length > 0);
    assert.ok(display.paths.every(p => p.strokeColor?.r === 1 && p.strokeColor.g === 0 && p.strokeColor.b === 0));
  });

  it(`preserves explicit colors on wrapped double underlines (${route})`, async () => {
    const result = await convert(document(`<w:p>${run("Red words ".repeat(3) + "end", '<w:color w:val="000000"/><w:u w:val="double" w:color="ff0000"/>')}</w:p><w:sectPr><w:pgSz w:w="2400" w:h="15840"/><w:pgMar w:left="200" w:right="200"/></w:sectPr>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.ok(new Set(display.glyphs.map(g => g.baselineY)).size > 1);
    assert.ok(display.glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
    assert.ok(display.paths.length > 2);
    assert.ok(display.paths.every(p => p.strokeColor?.r === 1 && p.strokeColor.g === 0 && p.strokeColor.b === 0));
    for (const glyph of display.glyphs.filter(g => g.unicode !== " ")) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const lines = display.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle &&
          [0.8, 2.1].some(offset => Math.abs(start.y - glyph.baselineY + offset) < 0.001);
      });
      assert.equal(lines.length, 2);
    }
  });

  for (const color of ["GG0000", "FFF", "", "F".repeat(65)]) it(`rejects invalid underline color ${color.length > 6 ? "oversized" : color} atomically (${route})`, async () => {
    const result = await convert(document(`<w:p>${run("Invalid", `<w:u w:val="single" w:color="${color}"/>`)}</w:p>`), route);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("DOCX run underline color"), result.stderr);
  });

  it(`keeps underline color independent across mixed DOCX runs (${route})`, async () => {
    const cases = [
      {text: "Red Words", properties: '<w:color w:val="000000"/><w:u w:val="single" w:color="FF0000"/><w:strike/>', textColor: [0, 0, 0], lineColor: [255, 0, 0]},
      {text: "Auto", properties: '<w:color w:val="0000FF"/><w:u w:val="single" w:color="auto"/>', textColor: [0, 0, 255], lineColor: [255, 255, 255]},
      {text: "Fallback", properties: '<w:color w:val="008000"/><w:u w:val="single"/>', textColor: [0, 128, 0], lineColor: [0, 128, 0]},
      {text: "Themed", properties: '<w:color w:val="000000"/><w:u w:val="single" w:color="ff0000" w:themeColor="accent1" w:themeShade="80"/>', textColor: [0, 0, 0], lineColor: [255, 0, 0]},
      {text: "ThemeAuto", properties: '<w:color w:val="0000FF"/><w:u w:val="single" w:color="auto" w:themeColor="accent1"/>', textColor: [0, 0, 255], lineColor: [255, 255, 255]},
      {text: "TextAuto", properties: '<w:color w:val="auto"/><w:u w:val="single"/>', textColor: [0, 0, 0], lineColor: [0, 0, 0]},
      {text: "OffAuto", properties: '<w:u w:val="none" w:color="auto"/>', textColor: [0, 0, 0]},
      {text: "Black", properties: '<w:color w:val="FF0000"/><w:u w:val="single" w:color="000000"/>', textColor: [255, 0, 0], lineColor: [0, 0, 0]},
      {text: "Off", properties: '<w:u w:val="none" w:color="FF0000"/>', textColor: [0, 0, 0]},
      {text: "Plain", properties: '', textColor: [0, 0, 0]},
    ];
    const result = await convert(document(`<w:p>${cases.map(c => run(c.text, c.properties)).join("")}</w:p>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    const rgb = (color: {r: number; g: number; b: number}) => [color.r, color.g, color.b].map(c => Math.round(c * 255));
    assert.deepEqual(display.glyphs.map(g => [g.unicode, rgb(g.color)]), cases.flatMap(c => Array.from(c.text).map(char => [char, c.textColor])));
    let index = 0;
    for (const c of cases) for (const char of c.text) {
      const glyph = display.glyphs[index++]!;
      assert.equal(glyph.unicode, char);
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const lines = display.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y < glyph.baselineY;
      });
      assert.equal(lines.length, c.lineColor ? 1 : 0, `underline for ${c.text}`);
      if (c.lineColor) assert.deepEqual(rgb(lines[0]!.strokeColor!), c.lineColor);
    }
    const strikes = display.paths.filter(path => path.segments[0]!.kind === "move" && path.segments[0]!.y > display.glyphs[0]!.baselineY);
    assert.equal(strikes.length, 1, "one continuous strike covers both words and their space");
    for (const glyph of display.glyphs.slice(0, cases[0]!.text.length)) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const points = strikes[0]!.segments.filter(point => point.kind === "move" || point.kind === "line");
      assert.ok(points[0]!.x <= middle && points[1]!.x >= middle);
    }
    assert.ok(strikes.every(path => rgb(path.strokeColor!).every(c => c === 0)));
  });

}

for (const route of ["command", "async"] as const) it(`keeps shaped underline paint separate from glyphs and strike (${route})`, async () => {
  const result = await convert(document(`<w:p><w:pPr><w:bidi/></w:pPr>${run("مرحبا", '<w:color w:val="000000"/><w:u w:val="double" w:color="FF0000"/><w:strike/>')}</w:p>`), route);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
  assert.ok(display.glyphs.length > 0);
  assert.ok(display.glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 0));
  const red = display.paths.filter(p => p.strokeColor?.r === 1 && p.strokeColor.g === 0 && p.strokeColor.b === 0);
  const black = display.paths.filter(p => p.strokeColor?.r === 0 && p.strokeColor.g === 0 && p.strokeColor.b === 0);
  assert.ok(black.length > 0);
  assert.equal(red.length, black.length * 2);
  assert.equal(display.paths.length, red.length + black.length);
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves colored-underlined DOCX and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document(`<w:p>${run("Target", '<w:u w:val="single" w:color="FF0000"/>')}</w:p>`), previous = encode("existing output");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel colored underline PDF");
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
});

for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Courier New"])
for (const kern of [0, 20])
for (const text of ["HH HH", "HH\u00a0HH"])
it(`preserves dotted underline RGB independently of glyphs: ${family}, kern ${kern}, ${JSON.stringify(text)} (${route})`, async () => {
  const displays = [];
  for (const color of ["0000FF", "FF0000", "12ABCD"]) {
    const result = await convert(document(`<w:p>${run(text, `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="24"/><w:kern w:val="${kern}"/><w:color w:val="0000FF"/><w:u w:val="dotted" w:color="${color}"/>`)}</w:p>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), text);
    assert.ok(display.glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 1));
    assert.ok(display.paths.length > 0);
    const expected = [0, 2, 4].map(i => parseInt(color.slice(i, i + 2), 16));
    for (const path of display.paths) {
      assert.ok(path.strokeColor);
      assert.deepEqual([path.strokeColor.r, path.strokeColor.g, path.strokeColor.b].map(c => Math.round(c * 255)), expected);
    }
    displays.push(display);
  }
  for (const display of displays.slice(1)) {
    assert.deepEqual(display.glyphs, displays[0]!.glyphs);
    assert.deepEqual(display.paths.map(({strokeColor: _color, ...path}) => path), displays[0]!.paths.map(({strokeColor: _color, ...path}) => path));
  }
});

for (const route of ["file", "async"] as const)
it(`preserves shaped dotted red underline (${route})`, async () => {
  const result = await convert(document(`<w:p>${run("HH\u00a0HH", '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:kern w:val="20"/><w:color w:val="0000FF"/><w:u w:val="dotted" w:color="FF0000"/>')}</w:p>`), route);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
  assert.ok(display.paths.length > 0);
  assert.ok(display.paths.every(p => p.strokeColor?.r === 1 && p.strokeColor.g === 0 && p.strokeColor.b === 0));
});

// Recorded @matbee/libreoffice-converter 2.7.2 paints explicit auto like FFFFFF;
// omitted paint follows the blue glyphs. Shading makes the white line visible.
for (const route of ["command", "sync"] as const)
for (const family of ["Arial", "Courier New"])
for (const [kind, kern] of [["single", 0], ["dotted", 20]] as const)
for (const shading of ["", '<w:shd w:fill="333333"/>'])
it(`distinguishes explicit auto underline paint: ${family}, ${kind}, shaded=${!!shading} (${route})`, async () => {
  const displays = [];
  const outputs = [];
  for (const color of [undefined, "auto", "FFFFFF", "FF0000"]) {
    const result = await convert(document(`<w:p>${run("HH HH", `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/><w:sz w:val="24"/><w:kern w:val="${kern}"/><w:color w:val="0000FF"/>${shading}<w:u w:val="${kind}"${color === undefined ? "" : ` w:color="${color}"`}/>`)}</w:p>`), route);
    assert.equal(result.exitCode, 0, result.stderr);
    const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "HH HH");
    assert.ok(display.glyphs.every(g => g.color.r === 0 && g.color.g === 0 && g.color.b === 1));
    const strokes = display.paths.filter(path => path.strokeColor);
    assert.ok(strokes.length > 0);
    const expected = color === undefined ? {r: 0, g: 0, b: 1} : color === "FF0000" ? {r: 1, g: 0, b: 0} : {r: 1, g: 1, b: 1};
    for (const path of strokes) assert.deepEqual(path.strokeColor, expected);
    displays.push(display); outputs.push(result.output);
  }
  assert.deepEqual(outputs[1], outputs[2], "explicit auto and white produce identical PDF bytes");
  for (const display of displays.slice(1)) {
    assert.deepEqual(display.glyphs, displays[0]!.glyphs);
    assert.deepEqual(display.paths.map(({strokeColor: _color, ...path}) => path), displays[0]!.paths.map(({strokeColor: _color, ...path}) => path));
  }
});
