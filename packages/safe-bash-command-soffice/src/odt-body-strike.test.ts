import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const strike = 'style:text-line-through-style="solid" style:text-line-through-type="single"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file") {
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

for (const route of ["command", "file"] as const) {
  it(`matches the supplied single-strike body geometry without changing its text (${route})`, async () => {
    const load = async (name: string) => convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-body-strike/odt-body-${name}.odt`, import.meta.url))), route);
    const plain = await load("plain"), marked = await load("strike");
    assert.deepEqual(marked.glyphs, plain.glyphs);
    const body = marked.glyphs;
    assert.equal(body.map(g => g.unicode).join(""), "ODT marker");
    assert.ok(body.every(g => g.fontName === "Helvetica" && g.fontSize === 12));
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
    assert.ok(Math.abs(body[0]!.matrix[4] - 54.1) < 0.11);
    assert.ok(Math.abs(right - 120.1) < 0.11);
    assert.ok(Math.abs(right - body[0]!.matrix[4] - 66) < 0.001);
    assert.ok(Math.abs(marked.height - body[0]!.baselineY - 65.25) < 0.001);
  });

  for (const reset of ['style:text-line-through-style="none"', 'style:text-line-through-type="none"']) {
    it(`inherits strike, restores nested spans and honors ${reset} (${route})`, async () => {
      const body = '<text:p text:style-name="Child">A<text:span text:style-name="Off">B<text:span text:style-name="OnChild">C<text:span>D</text:span></text:span>E</text:span>F<text:span text:style-name="Off"/>G</text:p><text:p>H</text:p><text:p text:style-name="OffP">I</text:p>';
      const styles = (decoration: string) => '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt" ' + decoration + '/></style:default-style>' +
        style("Parent", "paragraph", `fo:font-weight="bold" fo:font-style="italic" fo:color="#ff0000" ${decoration}`) + style("Child", "paragraph", "", "Parent") +
        style("Parent", "text", 'style:text-line-through-style="none"') + style("Off", "text", reset) + style("OffP", "paragraph", reset) +
        style("On", "text", decoration) + style("OnChild", "text", "", "On");
      const marked = await convert(document(body, styles(strike)), route);
      const plain = await convert(document(body, styles("")), route);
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
        for (const path of strokes) assert.deepEqual(path.strokeColor, glyph.color);
      }
    });
  }

  for (const size of [12, 24]) it(`uses font strike metrics for shaped body text at ${size}pt (${route})`, async () => {
    const body = '<text:p text:style-name="Body">A&#x200e;BC</text:p>';
    const styles = (decoration: string) => style("Body", "paragraph", `fo:font-family="Arial" fo:font-size="${size}pt" fo:color="#ff0000" ${decoration}`);
    const marked = await convert(document(body, styles(strike)), route);
    const plain = await convert(document(body, styles("")), route);
    assert.deepEqual(marked.glyphs, plain.glyphs);
    assert.equal(plain.paths.length, 0);
    assert.equal(marked.paths.length, 3);
    for (const glyph of marked.glyphs) {
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      const strokes = marked.paths.filter(path => {
        const [start, end] = path.segments;
        return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle;
      });
      assert.equal(strokes.length, 1);
      const path = strokes[0]!, start = path.segments[0]!;
      assert.ok(start.kind === "move");
      assert.ok(Math.abs(start.y - glyph.baselineY - size * 31 / 120) < 0.001);
      assert.ok(Math.abs(path.strokeWidth - size * 0.05) < 0.001);
      assert.deepEqual(path.strokeColor, glyph.color);
    }
  });

  it(`keeps body underline and strikethrough independent (${route})`, async () => {
    const input = document('<text:p>A<text:span text:style-name="Strike">B</text:span><text:span text:style-name="Underline">C</text:span><text:span text:style-name="Both">D</text:span>E</text:p>',
      style("Strike", "text", strike) + style("Underline", "text", 'style:text-underline-style="solid"') + style("Both", "text", 'style:text-underline-style="solid"', "Strike"));
    const {glyphs, paths} = await convert(input, route);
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
  const input = document('<text:p text:style-name="Strike">Body</text:p>', style("Strike", "paragraph", strike)), previous = encode("previous PDF");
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
