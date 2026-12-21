import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, automatic = "", styles = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});

async function convert(input: Uint8Array, route: "command" | "file", previous?: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    if (previous) await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return {result, diagnostic, output: await readFuseFile(fs, "/input.pdf")};
  } finally {await fs.destroy();}
}

{
  it(`preserves the supplied ODT paragraph italic (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-italic.odt", import.meta.url)));
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "ODT styled");
    assert.ok(glyphs.every(g => g.fontName === "LiberationSans-Italic" && g.fontSize === 11));
  });

  it(`inherits paragraph and span italic with nested normal resets and adjacent regular runs (command)`, async () => {
    const input = document('<text:p>Before</text:p><text:p text:style-name="Child">  é&amp;<text:span text:style-name="Normal">N<text:span text:style-name="SpanChild">I<text:span>J</text:span></text:span>R</text:span>K<text:span text:style-name="Normal"/>L  </text:p><text:p text:style-name="Reset">Reset</text:p><text:p>After</text:p>',
      style("Child", "paragraph", 'fo:font-size="18pt"', "Parent") + style("Normal", "text", 'fo:font-style="normal" fo:font-size="9pt"') + style("SpanChild", "text", "", "SpanParent") + style("Reset", "paragraph", 'fo:font-style="normal"', "Parent"),
      style("Parent", "paragraph", 'fo:font-style="italic" fo:font-size="14pt" fo:color="#ff0000"') + style("Parent", "text", 'fo:font-style="normal"') + style("SpanParent", "text", 'fo:font-style="italic"'));
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    // Writer already retains one normalized terminal body space.
    const expected = [["Before", false, 11], ["é&", true, 18], ["N", false, 9], ["IJ", true, 9], ["R", false, 9], ["KL ", true, 18], ["Reset", false, 14], ["After", false, 11]] as const;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName, g.fontSize]), expected.flatMap(([text, italic, size]) => Array.from(text).map(char => [char, italic ? "Helvetica-Oblique" : "Helvetica", size])));
    assert.ok(glyphs.slice(6, -5).every(g => g.color.r === 1 && g.color.g === 0 && g.color.b === 0));
  });

  it(`combines inherited bold with italic and resets each independently (command)`, async () => {
    const input = document('<text:p text:style-name="Both">A<text:span text:style-name="Upright">B</text:span><text:span text:style-name="Light">C</text:span>D</text:p>',
      style("Both", "paragraph", 'fo:font-style="italic"', "Bold") + style("Upright", "text", 'fo:font-style="normal"') + style("Light", "text", 'fo:font-weight="normal"'),
      style("Bold", "paragraph", 'fo:font-weight="bold" fo:font-size="16pt"'));
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName, g.fontSize]), [["A", "Helvetica-BoldOblique", 16], ["B", "Helvetica-Bold", 16], ["C", "Helvetica-Oblique", 16], ["D", "Helvetica-BoldOblique", 16]]);
  });

  it(`preserves paragraph default italic and explicit normal (command)`, async () => {
    const input = document('<text:p>A<text:span text:style-name="Normal">B</text:span>C</text:p><text:p text:style-name="Missing">D</text:p><text:p text:style-name="Reset">E</text:p>',
      style("Normal", "text", 'fo:font-style="normal"') + style("Reset", "paragraph", 'fo:font-style="normal"'),
      '<style:default-style style:family="paragraph"><style:text-properties fo:font-style="italic"/></style:default-style>');
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.map(g => [g.unicode, g.fontName]), Array.from("ABCDE").map((char, i) => [char, i === 1 || i === 4 ? "Helvetica" : "Helvetica-Oblique"]));
  });

  it(`rejects cyclic italic inheritance without replacing the destination (command)`, async () => {
    const previous = encode("previous PDF");
    const input = document('<text:p><text:span text:style-name="A">Cycle</text:span></text:p>', style("A", "text", 'fo:font-size="12pt" fo:color="#000000"', "B") + style("B", "text", "", "A"));
    const {result, diagnostic, output} = await convert(input, "command", previous);
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("inheritance cycle"));
    assert.deepEqual(output, previous);
  });
}

for (const failure of ["input limit", "output limit", "cancel"] as const) it(`italic ODT preserves source and destination on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="Italic">Italic</text:p>', style("Italic", "paragraph", 'fo:font-style="italic"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel italic conversion");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
