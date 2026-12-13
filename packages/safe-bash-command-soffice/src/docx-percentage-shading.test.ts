import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxShading} from "./docx-shading.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(shading: string, textColor = "auto") {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:trPr><w:trHeight w:val="440" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>${shading}</w:tcPr><w:p><w:r><w:rPr>${textColor ? `<w:color w:val="${textColor}"/>` : ""}</w:rPr><w:t>Target</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Neighbor</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr><w:pgMar w:left="1080" w:right="1080" w:top="1220" w:bottom="1440"/></w:sectPr></w:body></w:document>`)});
}

// Recorded Matbee LibreOffice WASM 2.7.2 cell fills (black/white and CC3300/66CCFF).
const samples = [
  ["clear", "ffffff", "66ccff"], ["solid", "000000", "cc3300"],
  ["pct5", "f2f2f2", "6bc4f2"], ["pct12", "dfdfdf", "72b8df"],
  ["pct20", "cccccc", "7aadcc"], ["pct37", "9f9f9f", "8c929f"],
  ["pct50", "7f7f7f", "997f7f"], ["pct75", "3f3f3f", "b2593f"],
  ["pct95", "0c0c0c", "c63a0c"]
] as const;

for (const route of ["sync", "file", "async", "command"] as const) {
  async function convert(shading: string, textColor = "auto") {
    const input = document(shading, textColor), original = input.slice(), previous = encode("previous PDF");
    const files = new Map([["/doc.docx", input], ["/doc.pdf", previous]]), fs = createMemoryFuseFileSystem();
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const output = route === "file" || route === "command" ? await readFuseFile(fs, "/doc.pdf") : files.get("/doc.pdf")!;
    assert.deepEqual(files.get("/doc.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    if (result.exitCode) assert.deepEqual(output, previous);
    return {output, exitCode: result.exitCode, stderr: "stderr" in result ? result.stderr : stderr};
  }

  it(`renders recorded cell percentage blends and preserves geometry (${route})`, async () => {
    const control = await convert("");
    assert.equal(control.exitCode, 0, control.stderr);
    const baseline = PdfDocument.load(control.output).getPage(0).evaluateDisplayList();
    for (const [kind, mono, color] of samples) for (const palette of ["mono", "color"] as const) {
      if ((route === "async" || route === "command") && (kind !== "pct50" || palette !== "color")) continue;
      const result = await convert(`<w:shd w:val="${kind}" w:color="${palette === "mono" ? "000000" : "CC3300"}" w:fill="${palette === "mono" ? "FFFFFF" : "66CCFF"}"/>`);
      assert.equal(result.exitCode, 0, `${kind}/${palette}: ${result.stderr}`);
      const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      const fills = display.paths.filter(path => path.fillColor);
      assert.equal(fills.length, 1);
      assert.deepEqual(fills[0]!.segments, [{kind: "rect", x: 54, y: 709, width: 252, height: 22}]);
      const expected = palette === "mono" ? mono : color;
      for (const [i, channel] of ["r", "g", "b"].entries())
        assert.ok(Math.abs(fills[0]!.fillColor![channel as "r" | "g" | "b"] - parseInt(expected.slice(i * 2, i * 2 + 2), 16) / 255) < 0.00001, `${kind}/${palette}/${channel}`);
      assert.deepEqual(display.paths.filter(path => path !== fills[0]), baseline.paths, "only the selected cell is painted");
      assert.deepEqual(display.glyphs.map(({color: _color, outline, ...glyph}) => ({...glyph, outline: outline?.segments})), baseline.glyphs.map(({color: _color, outline, ...glyph}) => ({...glyph, outline: outline?.segments})), "text and positions are unchanged");
      assert.deepEqual(display.glyphs.slice(6), baseline.glyphs.slice(6), "neighboring text is unchanged");
      const whiteText = palette === "mono" ? ["solid", "pct50", "pct75", "pct95"].includes(kind) : ["solid", "pct37", "pct50", "pct75", "pct95"].includes(kind);
      for (const glyph of display.glyphs.slice(0, 6)) assert.deepEqual(glyph.color, whiteText ? {r: 1, g: 1, b: 1} : {r: 0, g: 0, b: 0});
    }
  });

  if (route === "sync" || route === "file") it(`keeps authored text colors and contrasts omitted text color (${route})`, async () => {
    for (const [textColor, expected] of [["", {r: 1, g: 1, b: 1}], ["000000", {r: 0, g: 0, b: 0}], ["00FF00", {r: 0, g: 1, b: 0}]] as const) {
      const result = await convert('<w:shd w:val="pct50" w:color="CC3300" w:fill="66CCFF"/>', textColor);
      assert.equal(result.exitCode, 0, result.stderr);
      const display = PdfDocument.load(result.output).getPage(0).evaluateDisplayList();
      for (const glyph of display.glyphs.slice(0, 6)) assert.deepEqual(glyph.color, expected);
    }
  });

  it(`rejects invalid percentage shading atomically (${route})`, async () => {
    for (const attributes of ['w:val="pct13"', 'w:val="pct50" w:color="bad"', 'w:val="pct50" w:fill="bad"', 'w:val="pct50" w:themeFill="accent1"', 'w:val="diagStripe"']) {
      const result = await convert(`<w:shd ${attributes}/>`);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("DOCX cell shading"), result.stderr);
    }
  });
}

it("supports every OOXML percentage enum, including fractional percentages", () => {
  // Integer channel results from the pinned LibreOffice CellColorHandler's 1000-point weights.
  const colors = [
    ["pct5", "6bc4f2"], ["pct10", "70bce5"], ["pct12", "72b8df"], ["pct15", "75b5d8"],
    ["pct20", "7aadcc"], ["pct25", "7fa5bf"], ["pct30", "849eb2"], ["pct35", "8996a5"],
    ["pct37", "8c929f"], ["pct40", "8e8e99"], ["pct45", "93878c"], ["pct50", "997f7f"],
    ["pct55", "9e7772"], ["pct60", "a37066"], ["pct62", "a56c5f"], ["pct65", "a86859"],
    ["pct70", "ad604c"], ["pct75", "b2593f"], ["pct80", "b75133"], ["pct85", "bc4926"],
    ["pct87", "bf461f"], ["pct90", "c14219"], ["pct95", "c63a0c"]
  ];
  for (const [kind, expected] of colors) assert.equal(docxShading(kind, "66CCFF", "CC3300", false, "cell"), expected, kind);
});

it("distinguishes omitted foreground from automatic black and defaults backgrounds to white", () => {
  for (const fill of [undefined, "auto", "FFFFFF"]) {
    assert.equal(docxShading("pct50", fill, undefined, false, "cell"), "ffffff");
    assert.equal(docxShading("pct50", fill, "auto", false, "cell"), "7f7f7f");
    assert.equal(docxShading("pct50", fill, "000000", false, "cell"), "7f7f7f");
  }
  assert.equal(docxShading("pct50", "66ccff", undefined, false, "cell"), "b2e5ff");
  assert.equal(docxShading("pct50", "66ccff", "auto", false, "cell"), "33667f");
  assert.equal(docxShading("pct50", "auto", "auto", false, "cell", "FF0000", "00FF00"), "7f7f7f", "percentages do not reveal inherited or table fills");
  assert.throws(() => docxShading("pct50", "FFFFFF", "000000", false, "paragraph"), /Unsupported DOCX paragraph shading/);
});

for (const route of ["file", "command"] as const) for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves percentage-shaded source, sentinel output and cleanup on ${failure} (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<w:shd w:val="pct50" w:color="CC3300" w:fill="66CCFF"/>'), previous = encode("previous PDF"), reason = new Error("cancel shaded PDF");
  await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
  const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
  const filesystem = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {controller.abort(reason); return fs.publish!(...args);}};
  const args = ["--convert-to", "pdf", "/doc.docx"], io = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
  await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {filesystem, limits, ...io})
    : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), stdin: toByteSource(""), ...io}),
  error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});
