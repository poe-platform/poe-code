import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, extension: string, route = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, `/input.${extension}`, input);
    const args = ["--headless", "--convert-to", "pdf", `/input.${extension}`];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, `/input.${extension}`), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odf-table-alignment/${name}`, import.meta.url)));
for (const route of ["command", "file"]) {
  it(`right-aligns the supplied Writer cells while retaining the After paragraph (${route})`, async () => {
    const left = await convert(await fixture("odt-table-layout-plain.odt"), "odt", route);
    const right = await convert(await fixture("odt-table-layout-align-right.odt"), "odt", route);
    assert.equal(right.glyphs.map(g => g.unicode).join(""), "R1C1R1C2R2C1R2C2After");
    assert.deepEqual(right.glyphs.map(g => [g.unicode, g.fontSize, g.baselineY]), left.glyphs.map(g => [g.unicode, g.fontSize, g.baselineY]));
    for (let cell = 0; cell < 4; cell++) {
      // Recorded LibreOffice WASM 24.8.8 device paint origins.
      assert.equal(left.glyphs[cell * 4]!.matrix[4], 54.1 + cell % 2 * 144);
      assert.equal(right.glyphs[cell * 4]!.matrix[4], 167.45 + cell % 2 * 144);
      const end = right.glyphs[cell * 4 + 3]!;
      assert.ok(Math.abs(end.matrix[4] + end.advanceWidth - (198.122 + cell % 2 * 144)) < 0.000001);
    }
    assert.equal(left.glyphs[16]!.matrix[4], 54.1);
    // Native After origin includes device rounding after the whole-twip layout width.
    assert.ok(Math.abs(right.glyphs[16]!.matrix[4] - 532.8) < 0.000001);
  });
  for (const [alignment, factor] of [["left", 0], ["center", 0.5], ["right", 1]] as const)
    it(`aligns the supplied Impress cells ${alignment} within their padded bounds (${route})`, async () => {
      const display = await convert(await fixture(`odp-cell-format-align-${alignment}.odp`), "odp", route);
      assert.equal(display.glyphs.map(g => g.unicode).join(""), "A1B1A2B2");
      for (let cell = 0; cell < 4; cell++) {
        const line = display.glyphs.slice(cell * 2, cell * 2 + 2);
        const width = line.reduce((sum, g) => sum + g.advanceWidth, 0);
        const expected = 72 + cell % 2 * 144 + 7.2 + (144 - 14.4 - width) * factor;
        assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.02, `${line[0]!.matrix[4]} != ${expected}`);
      }
    });
}

function document(extension: string, control: boolean, padding: number[], cyclic = false) {
  const style = (name: string, alignment: string, parent = "") => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:paragraph-properties fo:text-align="${control ? "left" : alignment}"/></style:style>`;
  const table = `<table:table table:style-name="Table"><table:table-column table:style-name="Column" table:number-columns-repeated="3"/><table:table-row>${["Left", "Center", "Right"].map(name => `<table:table-cell table:style-name="Cell"><text:p text:style-name="${cyclic ? "Cycle" : name}">  Alpha <text:span text:style-name="Bold">écho beta</text:span> gamma delta epsilon<text:line-break/>Tail</text:p><text:p>Endé</text:p><text:p text:style-name="Left">Reset</text:p></table:table-cell>`).join("")}</table:table-row></table:table>`;
  const after = '<text:p text:style-name="Right">After</text:p>';
  const body = extension === "odt" ? `<office:text>${table}${after}</office:text>` : `<office:presentation><draw:page><draw:frame draw:style-name="Neutral" svg:x="72pt" svg:y="72pt" svg:width="432pt" svg:height="144pt">${table}</draw:frame><draw:frame draw:style-name="Neutral" svg:x="72pt" svg:y="400pt" svg:width="432pt" svg:height="50pt"><draw:text-box>${after}</draw:text-box></draw:frame></draw:page></office:presentation>`;
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
  return createStoredZipArchive({
    "mimetype": encode(`application/vnd.oasis.opendocument.${extension === "odt" ? "text" : "presentation"}`),
    "META-INF/manifest.xml": encode(`<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.${extension === "odt" ? "text" : "presentation"}"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/></manifest:manifest>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Table" style:family="table"><style:table-properties style:width="432pt" table:align="left"/></style:style><style:style style:name="Neutral" style:family="graphic"><style:graphic-properties draw:fill="none" draw:stroke="none"/></style:style>${style("Left", "start", "Parent")}${style("Right", "right", "Parent")}<style:style style:name="Center" style:family="paragraph" style:parent-style-name="Parent"/><style:style style:name="Cycle" style:family="paragraph" style:parent-style-name="Cycle"/><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold" fo:font-size="16pt"/></style:style><style:style style:name="Column" style:family="table-column"><style:table-column-properties style:column-width="144pt"/></style:style><style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding-left="${padding[0]}pt" fo:padding-right="${padding[1]}pt" fo:padding-top="9pt" fo:padding-bottom="3pt" fo:background-color="#eeeeee"/></style:style></office:automatic-styles><office:body>${body}</office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>${style("Parent", "center")}<style:default-style style:family="paragraph"><style:paragraph-properties fo:text-align="${control ? "left" : "end"}"/><style:text-properties fo:font-size="12pt"${extension === "odt" ? ' fo:font-family="Arial"' : ""}/></style:default-style></office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="612pt" fo:page-height="792pt" fo:margin="54pt"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
  });
}

// Recorded LibreOffice WASM 24.8.8 origins, in paragraph line order for each cell.
// Layout widths are quantized before alignment; painted glyph widths are not substitutes.
const writerOrigins: Record<string, number[][]> = {
  "6,6": [[60.1, 60.1, 60.1, 164.1, 60.1], [215.75, 214.75, 260.45, 308.1, 204.1], [371.4, 369.4, 460.8, 452.1, 348.1]],
  "18,9": [[72.1, 72.1, 72.1, 161.1, 72.1], [220.25, 219.25, 264.95, 305.1, 216.1], [368.4, 366.4, 457.8, 449.1, 360.1]],
  "0,0": [[54.1, 54.1, 54.1, 170.1, 54.1], [215.75, 214.75, 260.45, 314.1, 198.1], [377.4, 375.4, 466.8, 458.1, 342.1]]
};

for (const extension of ["odt", "odp"]) for (const padding of [[6, 6], [18, 9], [0, 0]])
  it(`preserves ${extension} wrapping, mixed runs and vertical layout with ${padding} padding`, async () => {
    const control = await convert(document(extension, true, padding), extension);
    const actual = await convert(document(extension, false, padding), extension);
    assert.deepEqual(actual.paths, control.paths);
    assert.deepEqual(actual.glyphs.map(g => [g.unicode, g.fontSize, g.fontName, g.baselineY]), control.glyphs.map(g => [g.unicode, g.fontSize, g.fontName, g.baselineY]));
    const cells = actual.paths.filter(path => path.fillColor).flatMap(path => path.segments).filter(s => s.kind === "rect");
    assert.equal(cells.length, 3);
    const count = (actual.glyphs.length - 5) / 3;
    for (let cell = 0; cell < 3; cell++) {
      const glyphs = actual.glyphs.slice(cell * count, (cell + 1) * count);
      assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), "AlphaéchobetagammadeltaepsilonTailEndéReset");
      const baselines = new Set(glyphs.map(g => g.baselineY));
      assert.ok(baselines.size >= 5, "first paragraph wraps and retains its manual break");
      for (const [lineIndex, baseline] of [...baselines].entries()) {
        const line = glyphs.filter(g => g.baselineY === baseline);
        while (line.at(-1)?.unicode === " ") line.pop();
        const text = line.map(g => g.unicode).join("");
        if (extension === "odt") {
          assert.equal(baselines.size, 5);
          assert.equal(text, ["Alpha écho beta", "gamma delta epsilon", "Tail", "Endé", "Reset"][lineIndex]);
          const expected = writerOrigins[padding.join(",")]![cell]![lineIndex]!;
          assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.000001, `${text}: ${line[0]!.matrix[4]} != ${expected}`);
          continue;
        }
        const width = line.reduce((sum, g) => sum + g.advanceWidth, 0);
        const factor = text === "Reset" ? 0 : text === "Endé" ? 1 : cell / 2;
        const expected = cells[cell]!.x + padding[0]! + (cells[cell]!.width - padding[0]! - padding[1]! - width) * factor;
        assert.ok(Math.abs(line[0]!.matrix[4] - expected) < 0.02, `${text}: ${line[0]!.matrix[4]} != ${expected}`);
      }
    }
  });

for (const failure of ["cycle", "input limit", "output limit", "cancel"] as const)
  it(`preserves aligned table source and existing output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = document("odt", false, [6, 6], failure === "cycle"), previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      const run = async () => command.execute({command: "soffice", cwd: "/", env: {},
        fs: failure === "cancel" ? {...fs, async publish(...args) {controller.abort(); return fs.publish!(...args);}} : fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      if (failure === "cycle") assert.equal((await run()).exitCode, 1);
      else await assert.rejects(run, failure === "cancel" ? {name: "AbortError"} : error => error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally {await fs.destroy();}
  });
