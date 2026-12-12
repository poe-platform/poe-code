import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

async function fixture(name = "odp-text-fill-red") {
  return new Uint8Array(await readFile(new URL(`./fixtures/odp-text-frame-fill/${name}.odp`, import.meta.url)));
}
async function variant(change: (content: string) => string) {
  const entries = readZipArchiveEntries(await fixture());
  entries.set("content.xml", new TextEncoder().encode(change(new TextDecoder().decode(entries.get("content.xml")))));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    if (previous) await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    if (!previous) assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    const output = await readFuseFile(fs, "/input.pdf");
    if (previous) { assert.notEqual(result.exitCode, 0); assert.deepEqual(output, previous); return; }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); }
}
for (const route of ["command", "file"] as const) {
  it(`paints the recorded frame fill without changing glyph placement (${route})`, async () => {
    const control = (await convert(await fixture("odp-text-top"), route))!;
    const pdf = (await convert(await fixture(), route))!;
    assert.deepEqual(pdf.extractPages().map(page => [page.width, page.height]), [[720, 540]]);
    const painted = pdf.getPage(0).evaluateDisplayList(), neutral = control.getPage(0).evaluateDisplayList();
    assert.equal(pdf.extractText().trim(), "MARKER");
    assert.deepEqual(painted.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.bbox, g.matrix, g.advanceWidth, g.outline?.segments]),
      neutral.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.bbox, g.matrix, g.advanceWidth, g.outline?.segments]));
    assert.ok(painted.glyphs.every(g => g.color.r === 1 && g.color.g === 1 && g.color.b === 1));
    assert.equal(neutral.paths.length, 0);
    assert.equal(painted.paths.length, 1);
    assert.deepEqual(painted.paths[0]!.segments, [{kind: "rect", x: 72, y: 324, width: 144, height: 144}]);
    assert.deepEqual(painted.paths[0]!.fillColor, {r: 1, g: 0, b: 0});
    assert.equal(painted.paths[0]!.strokeColor, undefined);
    assert.equal(painted.operations![0]!.kind, "path");
    assert.ok(painted.operations!.slice(1).every(op => op.kind === "glyph"));
  });
  it(`inherits fill, honors noFill and defaults adjacent frames to blue (${route})`, async () => {
    const pdf = (await convert(await variant(xml => xml
      .replace('style:name="TextNeutral" style:family="graphic"', 'style:name="Parent" style:family="graphic"')
      .replace('</office:automatic-styles>', '<style:style style:name="TextNeutral" style:family="graphic" style:parent-style-name="Parent"/><style:style style:name="NoFill" style:family="graphic" style:parent-style-name="Parent"><style:graphic-properties draw:fill="none"/></style:style></office:automatic-styles>')
      .replace('</draw:page>', '<draw:frame draw:style-name="NoFill" svg:x="3in" svg:y="1in" svg:width="2in" svg:height="2in"><draw:text-box><text:p>NO FILL</text:p></draw:text-box></draw:frame><draw:frame svg:x="5in" svg:y="1in" svg:width="2in" svg:height="2in"><draw:text-box><text:p>PLAIN</text:p></draw:text-box></draw:frame></draw:page>')), route))!;
    assert.deepEqual(pdf.getPage(0).evaluateDisplayList().paths.filter(path => path.fillColor).map(path => path.fillColor),
      [{r: 1, g: 0, b: 0}, {r: 0.447059, g: 0.623529, b: 0.811765}]);
    assert.equal(pdf.extractText().trim(), "MARKER\n\nNO FILL\n\nPLAIN");
  });
  it(`keeps overlapping frame paints interleaved with their text (${route})`, async () => {
    const pdf = (await convert(await variant(xml => xml.replace('</draw:page>', '<draw:frame draw:style-name="G" svg:x="2in" svg:y="2in" svg:width="3in" svg:height="1in"><draw:text-box><text:p>SECOND</text:p></draw:text-box></draw:frame></draw:page>')), route))!;
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.deepEqual(display.paths[1]!.segments, [{kind: "rect", x: 144, y: 324, width: 216, height: 72}]);
    assert.deepEqual(display.operations!.map(op => op.kind === "path" ? "fill" : op.kind === "glyph" ? op.value.unicode : op.kind),
      ["fill", ..."MARKER", "fill", ..."SECOND"]);
  });
  it(`retains an empty filled text frame (${route})`, async () => {
    const pdf = (await convert(await variant(xml => xml.replace('MARKER', '')), route))!;
    assert.equal(pdf.getPage(0).evaluateDisplayList().paths.length, 1);
    assert.equal(pdf.extractText().trim(), "");
  });
  it(`rejects invalid frame bounds without replacing output (${route})`, async () => {
    await convert(await variant(xml => xml.replace('svg:width="2in"', 'svg:width="-2in"')), route, new TextEncoder().encode("previous output"));
  });
}
