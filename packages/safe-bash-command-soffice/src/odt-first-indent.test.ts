import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}>${properties ? `<style:paragraph-properties ${properties}/>` : ""}</style:style>`;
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
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return {result, diagnostic, output: await readFuseFile(fs, "/input.pdf")};
  } finally { await fs.destroy(); }
}

for (const route of ["command", "file"] as const) for (const hanging of [false, true]) {
  it(`applies signed ODT first-line indentation, inheritance and resets (${route}, hanging=${hanging})`, async () => {
    const repeated = Array(30).fill("wrapping").join(" ");
    const input = document('<text:p>Before</text:p><text:p text:style-name="Child">Alpha<text:line-break/>Beta</text:p>' +
      `<text:p text:style-name="Child">${repeated}</text:p>` +
      '<text:p text:style-name="Zero">Reset<text:line-break/>Continuation</text:p><text:p>After</text:p>',
      style("Child", "", "Parent") + style("Zero", 'fo:text-indent="0pt"', "Parent"),
      style("Parent", hanging ? 'fo:margin-left="0.5in" fo:text-indent="-0.25in"' : 'fo:text-indent="0.25in"'));
    const {result, diagnostic, output} = await convert(input, route);
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    const lines = new Map<number, (typeof glyphs)[number][]>();
    for (const glyph of glyphs) {
      if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
      lines.get(glyph.baselineY)!.push(glyph);
    }
    const rows = [...lines.values()];
    assert.deepEqual(rows.slice(0, 3).map(line => line.map(g => g.unicode).join("")), ["Before", "Alpha", "Beta"]);
    assert.ok(rows.length > 7);
    assert.equal(rows.slice(3, -3).map(line => line.map(g => g.unicode).join("")).join(" "), repeated);
    const left = hanging ? 90 : 54;
    for (const [index, row] of rows.entries()) {
      const expected = index === 0 || index === rows.length - 1 ? 54 : index === 1 || index === 3 ? 72 : left;
      assert.ok(Math.abs(row[0]!.bbox[0] - expected) < 0.02, `line ${index}: expected ${expected}, got ${row[0]!.bbox[0]}`);
    }
  });
}

it("inherits default first-line indentation and honors explicit zero", async () => {
  const input = document('<text:p>Default<text:line-break/>Next</text:p><text:p text:style-name="Zero">Reset</text:p>',
    style("Zero", 'fo:text-indent="0pt"'), '<style:default-style style:family="paragraph"><style:paragraph-properties fo:text-indent="18pt"/></style:default-style>');
  const {result, diagnostic, output} = await convert(input, "command");
  assert.equal(result.exitCode, 0, diagnostic);
  const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs[0]!.bbox[0], 72);
  assert.equal(glyphs[7]!.bbox[0], 54);
  assert.equal(glyphs[11]!.bbox[0], 54);
});

for (const [name, first, continuation] of [["plain", 54, 54], ["first-indent", 72, 54], ["hanging-indent", 72, 90]] as const) {
  it(`matches recorded WASM indentation for the supplied ${name} fixture`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-first-indent/odt-layout-${name}.odt`, import.meta.url)));
    const {result, diagnostic, output} = await convert(input, "command");
    assert.equal(result.exitCode, 0, diagnostic);
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "AlphaBetaAfter");
    // Recorded LibreOffice WASM positions are 0.1 pt to the right of our page origin.
    assert.ok(Math.abs(glyphs[0]!.bbox[0] - first) < 0.02);
    assert.ok(Math.abs(glyphs[5]!.bbox[0] - continuation) < 0.02);
    assert.equal(glyphs[9]!.bbox[0], 54);
  });
}

it("preserves the previous output on invalid first-line indentation", async () => {
  const previous = encode("previous PDF");
  const {result, output} = await convert(document('<text:p text:style-name="Bad">Alpha</text:p>', style("Bad", 'fo:text-indent="bad"')), "command", previous);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(output, previous);
});
for (const failure of ["input limit", "output limit", "cancel"] as const) {
  it(`indented ODT preserves source and previous output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = document('<text:p text:style-name="Center">Centered</text:p>', style("Center", 'fo:text-indent="18pt"')), previous = encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.pdf", previous);
      const reason = new Error("cancel ODT PDF");
      const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
      await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
        stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally {await fs.destroy();}
  });
}
