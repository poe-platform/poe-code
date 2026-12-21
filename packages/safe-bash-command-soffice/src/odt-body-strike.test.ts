import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const strike = 'style:text-line-through-style="solid" style:text-line-through-type="single"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file" | "async") {
  if (route === "async") {
    const files = new Map([["/input.odt", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), input);
    assert.deepEqual([...files.keys()].sort(), ["/input.odt", "/input.pdf"]);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

{
  it(`matches the supplied single-strike body geometry without changing its text (command)`, async () => {
    const load = async (name: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-body-strike/odt-body-${name}.odt`, import.meta.url))), "command");
    const plain = await load("plain"), marked = await load("strike");
    assert.deepEqual(marked.glyphs, plain.glyphs);
    const body = marked.glyphs;
    assert.equal(body.map(g => g.unicode).join(""), "ODT marker");
    assert.ok(body.every(g => g.fontName === "LiberationSans" && g.fontSize === 12));
    assert.equal(plain.paths.length, 0);
    assert.ok(marked.paths.length > 0);
    let right = body[0]!.matrix[4];
    for (const path of marked.paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.ok(Math.abs(start.x - right) < 0.001, "continuous strike including the space");
      right = end.x;
      // Recorded LibreOffice WASM: X54.1–120.1, top-down Y62.15, width0.6, baseline65.25.
      assert.ok(Math.abs(marked.height - start.y - 62.15) < 0.001);
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(path.strokeWidth - 0.6) < 0.001);
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
    }
    assert.ok(Math.abs(body[0]!.matrix[4] - 54.1) < 0.001);
    assert.ok(Math.abs(right - 120.1) < 0.001);
    assert.ok(Math.abs(right - body[0]!.matrix[4] - 66) < 0.001);
    assert.ok(Math.abs(marked.height - body[0]!.baselineY - 65.25) < 0.001);
  });

  for (const family of ["Arial", "Times New Roman", "Courier New"])
  for (const reset of ['style:text-line-through-style="none"', 'style:text-line-through-type="none"']) {
    it(`inherits strike, restores nested spans and honors ${reset} in ${family} (command)`, async () => {
      const body = '<text:p text:style-name="Child">A<text:span text:style-name="Off">B<text:span text:style-name="OnChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffP">I</text:p>';
      const styles = (decoration: string) => `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="18pt" ` + decoration + '/></style:default-style>' +
        style("Parent", "paragraph", `fo:font-weight="bold" fo:font-style="italic" fo:color="#ff0000" ${decoration}`) + style("Child", "paragraph", "", "Parent") +
        style("Parent", "text", 'style:text-line-through-style="none"') + style("Off", "text", reset) + style("OffP", "paragraph", reset) +
        style("On", "text", decoration) + style("OnChild", "text", "", "On");
      const marked = await convert(document(body, styles(strike)), "command");
      const plain = await convert(document(body, styles("")), "command");
      const appearance = (page: typeof marked) => page.glyphs.map(g => ({text: g.unicode, font: g.fontName, size: g.fontSize, color: g.color, matrix: g.matrix.map(value => Math.round(value * 1000) / 1000)}));
      assert.deepEqual(appearance(marked), appearance(plain), "strike leaves font, color and layout unchanged");
      const glyphs = marked.glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHI");
      for (const glyph of marked.glyphs) {
        const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
        const strokes = marked.paths.filter(path => {
          const [start, end] = path.segments;
          return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + glyph.fontSize / 2;
        });
        assert.equal(strokes.length, Number("ACDFGH".includes(glyph.unicode)), glyph.unicode);
        for (const path of strokes) {
          assert.deepEqual(path.strokeColor, glyph.color);
          const start = path.segments[0]!;
          assert.ok(start.kind === "move");
          assert.ok(Math.abs(start.y - glyph.baselineY - (family === "Courier New" ? 4.2 : 4.7)) < 0.001);
          assert.equal(path.strokeWidth, family === "Courier New" ? 1.3 : 1);
        }
      }
    });
  }

  // Recorded LibreOffice WASM 2.7.2, Test: stroke width and distance above
  // the glyph baseline in points. All four font faces share these metrics.
  const reference = [
    {family: "Arial", sizes: [[11, 0.6, 2.9], [12, 0.6, 3.1], [12.5, 0.7, 3.3], [18, 1, 4.7], [24, 1.3, 6.3]]},
    {family: "Times New Roman", sizes: [[11, 0.6, 2.8], [12, 0.7, 3.1], [12.5, 0.7, 3.2], [18, 1, 4.7], [24, 1.3, 6.2]]},
    {family: "Courier New", sizes: [[11, 0.8, 2.5], [12, 0.8, 2.8], [12.5, 0.9, 2.9], [18, 1.3, 4.2], [24, 1.7, 5.6]]}
  ] as const;
  for (const {family, sizes} of reference)
  for (const [size, width, offset] of sizes)
  for (const face of ["", 'fo:font-weight="bold"', 'fo:font-style="italic"', 'fo:font-weight="bold" fo:font-style="italic"'])
  for (const shaped of [false, true]) it(`matches Writer single-strike metrics for ${family} ${size}pt ${face || "regular"} shaped=${shaped}`, async () => {
    const body = `<text:p text:style-name="Body">${shaped ? "&#x200e;" : ""}Test</text:p>`;
    const styles = (decoration: string) => style("Body", "paragraph", `fo:font-family="${family}" fo:font-size="${size}pt" fo:color="#ff0000" ${face} ${decoration}`);
    const marked = await convert(document(body, styles(strike)), "command");
    const plain = await convert(document(body, styles("")), "command");
    assert.deepEqual(marked.glyphs, plain.glyphs, "strike preserves glyphs, font, size, color and positions");
    assert.deepEqual([marked.width, marked.height], [plain.width, plain.height]);
    assert.equal(marked.glyphs.map(g => g.unicode).join(""), "Test");
    assert.equal(plain.paths.length, 0);
    for (const glyph of marked.glyphs) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = marked.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle;
      });
      assert.equal(strokes.length, 1, glyph.unicode);
    }
    for (const path of marked.paths) {
      const [start, end] = path.segments;
      assert.ok(start?.kind === "move" && end?.kind === "line");
      assert.equal(start.y, end.y);
      assert.ok(Math.abs(start.y - marked.glyphs[0]!.baselineY - offset) < 0.001, `offset ${start.y - marked.glyphs[0]!.baselineY}, expected ${offset}`);
      assert.ok(Math.abs(path.strokeWidth - width) < 0.001, `width ${path.strokeWidth}, expected ${width}`);
      assert.deepEqual(path.strokeColor, marked.glyphs[0]!.color);
    }
    // The bold-strike variant retains the original paint origins and lengths.
    const heavy = await convert(document(body, styles(`${strike} style:text-line-through-width="bold"`)), "command");
    const endpoints = (page: typeof marked) => page.paths.map(path => path.segments.map(segment => "x" in segment ? segment.x : undefined));
    assert.deepEqual(endpoints(marked), endpoints(heavy), "metric selection leaves X endpoints unchanged");
  });

  it("uses the same single-strike geometry through command, file and async APIs", async () => {
    const input = document('<text:p text:style-name="Body">Test</text:p>', style("Body", "paragraph", `fo:font-family="Courier New" fo:font-size="18pt" ${strike}`));
    const expected = await convert(input, "command");
    for (const route of ["file", "async"] as const) assert.deepEqual(await convert(input, route), expected);
  });

  it(`keeps body underline and strikethrough independent (command)`, async () => {
    const input = document('<text:p>A<text:span text:style-name="Strike">B</text:span><text:span text:style-name="Underline">C</text:span><text:span text:style-name="Both">D</text:span>E</text:p>',
      style("Strike", "text", strike) + style("Underline", "text", 'style:text-underline-style="solid"') + style("Both", "text", 'style:text-underline-style="solid"', "Strike"));
    const {glyphs, paths} = await convert(input, "command");
    const body = glyphs;
    assert.equal(body.map(g => g.unicode).join(""), "ABCDE");
    assert.equal(paths.length, 4);
    for (const glyph of body) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const offsets = paths.flatMap(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle ? [start.y - glyph.baselineY] : [];
      });
      assert.equal(offsets.filter(y => y > 0).length, Number("BD".includes(glyph.unicode)), glyph.unicode);
      assert.equal(offsets.filter(y => y < 0).length, Number("CD".includes(glyph.unicode)), glyph.unicode);
    }
  });
}

for (const failure of ["input", "output", "cancel"] as const) it(`preserves struck body source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Strike">AV<text:s text:c="2"/>jolt Test</text:p>', style("Strike", "paragraph", strike)), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel struck body conversion");
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
