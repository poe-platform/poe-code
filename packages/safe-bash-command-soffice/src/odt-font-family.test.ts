import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, measureStandard14TextWidth } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, automatic = "", styles = "", faces = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:font-face-decls>${faces}</office:font-face-decls><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:font-face-decls><style:font-face style:name="Serif" svg:font-family="'Times New Roman'"/></office:font-face-decls><office:styles>${styles}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    if (previous) await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return {result, diagnostic, output: await readFuseFile(fs, "/input.pdf")};
  } finally { await fs.destroy(); }
}

{
  for (const [name, font, referenceWidth] of [["serif", "Times-Roman", 51.59], ["mono", "LiberationMono", 66]] as const) {
    it(`paints the supplied ODT ${name} family with compatible glyph advances (command)`, async () => {
      const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-font-family/odt-${name}.odt`, import.meta.url)));
      const {result, diagnostic, output} = await convert(input, "command");
      assert.equal(result.exitCode, 0, diagnostic);
      const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), "ODT styled");
      assert.ok(glyphs.every(g => g.fontName === font && g.fontSize === 11));
      let x = glyphs[0]!.matrix[4];
      for (const glyph of glyphs) {
        assert.ok(Math.abs(glyph.matrix[4] - x) < 0.002);
        x += measureStandard14TextWidth(glyph.unicode, font === "LiberationMono" ? "Courier" : font, 11);
      }
      // Widths independently extracted from the supplied LibreOffice WASM PDFs.
      assert.ok(Math.abs(x - glyphs[0]!.matrix[4] - referenceWidth) < 0.1);
    });
  }

  it(`inherits referenced families and restores nested overrides and normal runs (command)`, async () => {
    const input = document('<text:p>Before</text:p><text:p text:style-name="Child">  Ré&amp;<text:span text:style-name="MonoChild">Mono<text:span text:style-name="Normal">Normal</text:span><text:span>Nested</text:span></text:span>Serif  </text:p><text:p>After</text:p>',
      style("Child", "paragraph", "", "Parent") + style("MonoChild", "text", "", "Mono") + style("Normal", "text", 'fo:font-family="Arial" fo:font-weight="normal" fo:font-style="normal"'),
      style("Parent", "paragraph", 'style:font-name="Serif" fo:font-size="14pt" fo:color="#ff0000"') + style("Parent", "text", 'fo:font-family="Arial"') + style("Mono", "text", 'fo:font-family="Courier New"'));
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const expected = [["Before", "Helvetica"], ["Ré&", "Times-Roman"], ["Mono", "LiberationMono"], ["Normal", "LiberationSans"], ["Nested", "LiberationMono"], ["Serif ", "Times-Roman"], ["After", "Helvetica"]];
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), expected.flatMap(([text, font]) => Array.from(text!, c => [c, font])));
    assert.ok(glyphs.slice(6, -5).every(g => g.fontSize === 14 && g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
    assert.ok([...glyphs.slice(0, 6), ...glyphs.slice(-5)].every(g => g.fontSize === 11));
  });

  it(`uses content font-face declarations and measures wrapping with the selected family (command)`, async () => {
    const input = document(`<text:p text:style-name="Mono">${"i".repeat(100)}</text:p><text:p text:style-name="Serif">${"i".repeat(100)}</text:p>`,
      style("Mono", "paragraph", 'style:font-name="Mono"') + style("Serif", "paragraph", 'fo:font-family="Times New Roman"'), "",
      '<style:font-face style:name="Mono" svg:font-family="&quot;Courier New&quot;"/>');
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.deepEqual(lines.map(line => line.length), [76, 24, 100]);
    assert.ok(lines.slice(0, 2).flat().every(g => g.fontName === "LiberationMono"));
    assert.ok(lines[2]!.every(g => g.fontName === "Times-Roman"));
    assert.ok(glyphs.every(g => g.bbox[2] <= 558.002));
  });

  it(`resolves the paragraph default and explicit sans reset (command)`, async () => {
    const input = document('<text:p>Default</text:p><text:p text:style-name="Sans">Reset</text:p><text:p>After</text:p>', style("Sans", "paragraph", 'fo:font-family="sans-serif"'),
      '<style:default-style style:family="paragraph"><style:text-properties style:font-name="Serif"/></style:default-style>');
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), [["Default", "Times-Roman"], ["Reset", "Helvetica"], ["After", "Times-Roman"]].flatMap(([text, font]) => Array.from(text!, c => [c, font])));
  });

  it(`keeps bold and italic variants across family overrides and explicit normal resets (command)`, async () => {
    const input = document('<text:p text:style-name="Serif">Serif<text:span text:style-name="Mono">Mono<text:span text:style-name="Normal">Normal</text:span>Mono</text:span>Serif</text:p><text:p>After</text:p>',
      style("Serif", "paragraph", 'fo:font-family="Times New Roman" fo:font-weight="bold" fo:font-style="italic"') + style("Mono", "text", 'fo:font-family="Courier New"') + style("Normal", "text", 'fo:font-family="Arial" fo:font-weight="normal" fo:font-style="normal"'));
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const expected = [["Serif", "Times-BoldItalic"], ["Mono", "LiberationMono-BoldItalic"], ["Normal", "LiberationSans"], ["Mono", "LiberationMono-BoldItalic"], ["Serif", "Times-BoldItalic"], ["After", "Helvetica"]];
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), expected.flatMap(([text, font]) => Array.from(text!, c => [c, font])));
  });

  it(`keeps font-face names local to their XML part and honors generic fallbacks (command)`, async () => {
    const input = document('<text:p text:style-name="Inherited">Serif</text:p><text:p text:style-name="Local">Mono</text:p><text:p text:style-name="Generic">Generic</text:p><text:p text:style-name="List">List</text:p>',
      style("Inherited", "paragraph", "", "Parent") + style("Local", "paragraph", 'style:font-name="Serif"') + style("Generic", "paragraph", 'style:font-name="Unavailable"') + style("List", "paragraph", 'fo:font-family="Missing, Times New Roman, serif"'),
      style("Parent", "paragraph", 'style:font-name="Serif"'),
      '<style:font-face style:name="Serif" svg:font-family="Courier New"/><style:font-face style:name="Unavailable" svg:font-family="Unavailable Font" style:font-family-generic="roman"/>');
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), [["Serif", "Times-Roman"], ["Mono", "LiberationMono"], ["GenericList", "Times-Roman"]].flatMap(([text, font]) => Array.from(text!, c => [c, font])));
  });
}

it("selects inherited Arial only for body paint and keeps layout and table families", async () => {
  const body = '<text:p text:style-name="Child">Body<text:span>Nested</text:span><text:span text:style-name="Reset">Reset</text:span>After</text:p>' +
    '<table:table xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><table:table-column/><table:table-row><table:table-cell><text:p text:style-name="Child">Cell</text:p></table:table-cell></table:table-row></table:table>';
  const childStyles = style("Child", "paragraph", "", "Parent") + style("Reset", "text", 'fo:font-family="Unavailable"');
  const parent = style("Parent", "paragraph", 'style:font-name="ArialFace"');
  const faces = '<style:font-face style:name="ArialFace" svg:font-family="&quot;Arial&quot;"/>';
  // Named styles resolve font-face declarations in their own XML part.
  const input = document(body, childStyles, parent, faces);
  const inherited = document(body, childStyles + parent, "", faces);
  for (const [source, selected] of [[input, "Helvetica"], [inherited, "LiberationSans"]] as const) {
    const {result, diagnostic, output} = await convert(source, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const expected = [["BodyNested", selected], ["Reset", "Helvetica"], ["After", selected], ["Cell", "Helvetica"]];
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), expected.flatMap(([text, font]) => Array.from(text!, c => [c, font])));
  }
  const lines: number[][] = [], decorations: unknown[] = [];
  for (const family of ["Arial", "Helvetica"]) {
    const {result, diagnostic, output} = await convert(document(`<text:p text:style-name="Body">${"Abc Def MW ".repeat(30)}</text:p>`,
      style("Body", "paragraph", `fo:font-family="${family}" fo:font-size="12.5pt" style:text-underline-style="solid" style:text-line-through-style="solid" fo:background-color="#ffff00"`)), "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    lines.push([...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y).length));
    decorations.push(PdfDocument.load(output).getPage(0).evaluateDisplayList().paths);
  }
  assert.ok(lines[0]!.length > 1);
  assert.deepEqual(lines[0], lines[1]);
  assert.equal(JSON.stringify(decorations[0], (_, value: unknown) => typeof value === "number" ? Number(value.toFixed(8)) : value),
    JSON.stringify(decorations[1], (_, value: unknown) => typeof value === "number" ? Number(value.toFixed(8)) : value));
});

for (const failure of ["output limit", "cancellation"] as const) it(`preserves font-family source and existing output on ${failure}`, async () => {
  const input = document('<text:p text:style-name="Mono">Marker</text:p>', style("Mono", "paragraph", 'fo:font-family="Courier New"'));
  const previous = encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel family conversion");
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : error => error === reason);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally { await fs.destroy(); }
});
