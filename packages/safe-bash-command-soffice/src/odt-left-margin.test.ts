import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${properties}/></style:style>`;
const document = (body: string, automatic = "", styles?: string) => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  ...(styles === undefined ? {} : {"styles.xml": encode(`<office:document-styles ${ns}><office:styles>${styles}</office:styles></office:document-styles>`)})
});

async function convert(input: Uint8Array, route: "command" | "file", invalid = false) {
  const fs = createMemoryFuseFileSystem(), previous = encode("Previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, invalid ? 1 : 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const output = await readFuseFile(fs, "/input.pdf");
    if (invalid) {assert.deepEqual(output, previous); return [];}
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const lines = new Map<number, (typeof glyphs)[number][]>();
    for (const glyph of glyphs) {
      if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
      lines.get(glyph.baselineY)!.push(glyph);
    }
    return [...lines.values()];
  } finally {await fs.destroy();}
}

{
  it(`applies the supplied ODT left margin to both lines and preserves the following paragraph (command)`, async () => {
    const outputs = [];
    for (const name of ["plain", "left-margin"]) outputs.push(await convert(new Uint8Array(await readFile(new URL(`./fixtures/odt-left-margin/odt-layout-${name}.odt`, import.meta.url))), "command"));
    const [plain, margin] = outputs;
    assert.deepEqual(margin!.map(line => line.map(g => g.unicode).join("")), ["Alpha", "Beta", "After"]);
    // Recorded LibreOffice WASM: [54.1, 54.1, 54.1] -> [90.1, 90.1, 54.1].
    assert.deepEqual(margin!.map((line, i) => Math.round((line[0]!.matrix[4] - plain![i]![0]!.matrix[4]) * 1000) / 1000), [36, 36, 0]);
    for (const [i, line] of margin!.entries()) assert.deepEqual(line.map(g => [g.baselineY, g.fontName, g.fontSize]), plain![i]!.map(g => [g.baselineY, g.fontName, g.fontSize]));
  });

  it(`inherits ODT margins, caches repeated styles and resets explicit zero (command)`, async () => {
    const lines = await convert(document('<text:p>Before</text:p><text:p text:style-name="Child">Inherited</text:p><text:p text:style-name="Child">Cached</text:p><text:p text:style-name="Zero">Reset</text:p><text:p text:style-name="Negative">Outdent</text:p><text:p>After</text:p>',
      style("Child", 'fo:text-align="left" fo:break-before="auto"', "Parent") + style("Zero", 'fo:margin-left="0pt"', "Child") + style("Negative", 'fo:margin-left="-9pt"'),
      style("Parent", 'fo:margin-left="0.5in"')), "command");
    assert.deepEqual(lines.map(line => line[0]!.matrix[4]), [54.1, 90.1, 90.1, 54.1, 45.1, 54.1]);
  });

  it(`resolves default ODT margins and automatic styles without styles.xml (command)`, async () => {
    const body = '<text:p>Default</text:p><text:p text:style-name="Zero">Reset</text:p><text:p text:style-name="Missing">Missing</text:p>';
    const defaults = '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-left="18pt"/></style:default-style>';
    const lines = await convert(document(body, defaults + style("Zero", 'fo:margin-left="0pt"')), "command");
    assert.deepEqual(lines.map(line => line[0]!.matrix[4]), [72.1, 54.1, 72.1]);
  });

  it(`wraps within the remaining ODT width and aligns within that width (command)`, async () => {
    const text = Array(50).fill("wrapping").join(" ");
    const plain = await convert(document(`<text:p>${text}</text:p>`), "command");
    const margin = await convert(document(`<text:p text:style-name="P">${text}</text:p>`, style("P", 'fo:margin-left="144pt"')), "command");
    assert.ok(margin.length > plain.length);
    assert.equal(margin.map(line => line.map(g => g.unicode).join("").trimEnd()).join(" "), text);
    assert.ok(margin.every(line => line[0]!.matrix[4] === 198.1 && line.at(-1)!.bbox[2] <= 558.11));
    for (const alignment of ["center", "right"]) {
      const [line] = await convert(document('<text:p text:style-name="P">Marker</text:p>', style("P", `fo:margin-left="144pt" fo:text-align="${alignment}"`)), "command");
      const position = alignment === "center" ? (line![0]!.bbox[0] + line!.at(-1)!.bbox[2]) / 2 : line!.at(-1)!.bbox[2];
      assert.ok(Math.abs(position - (alignment === "center" ? 378.1 : 558.1)) < 0.2);
    }
  });

  it(`preserves ODT list alignment and hanging indentation with a default paragraph margin (command)`, async () => {
    const list = '<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="1" style:num-suffix="."><style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment fo:margin-left="36pt" fo:text-indent="-18pt" text:label-followed-by="listtab" text:list-tab-stop-position="36pt"/></style:list-level-properties></text:list-level-style-number></text:list-style>';
    const lines = await convert(document(`<text:list text:style-name="L"><text:list-item><text:p>${"Word ".repeat(50)}End</text:p><text:p>Extra</text:p></text:list-item></text:list><text:p>After</text:p>`, list,
      '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-left="9pt"/></style:default-style>'), "command");
    assert.equal(lines[0]![0]!.matrix[4], 72.1);
    assert.equal(lines[0]![2]!.matrix[4], 90.1);
    assert.ok(lines.slice(1, -1).every(line => line[0]!.matrix[4] === 90.1));
    assert.equal(lines.at(-1)![0]!.matrix[4], 63.1);
  });

  for (const length of ["invalid", "504pt"]) it(`preserves the source and existing PDF on unusable ODT margin ${length} (command)`, async () => {
    await convert(document('<text:p text:style-name="P">Marker</text:p>', style("P", `fo:margin-left="${length}"`)), "command", true);
  });
}
