import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}">${properties}</style:style>`;
const fill = (color: string) => `<style:graphic-properties draw:fill="solid" draw:fill-color="#${color}" draw:stroke="none"/>`;
const color = (value: string) => `<style:text-properties fo:color="#${value}"/>`;
const frame = (name: string, body: string) => `<draw:frame draw:style-name="${name}" svg:x="1in" svg:y="1in" svg:width="2in" svg:height="2in"><draw:text-box>${body}</draw:text-box></draw:frame>`;
const deck = (body: string, automatic = "", styles = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:presentation><draw:page>${body}</draw:page></office:presentation></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odp", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odp"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odp"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odp", "input.pdf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
const black = {r: 0, g: 0, b: 0}, white = {r: 1, g: 1, b: 1}, red = {r: 1, g: 0, b: 0};

// Recorded LibreOffice WASM 24.8.8 results: automatic black/blue -> white;
// automatic white/yellow -> black; authored black/red stay authored.
for (const route of ["command", "file"] as const) it(`matches recorded frame contrast and preserves metrics and paint (${route})`, async () => {
  const cases = [
    ["white", black, white], ["black", white, black], ["yellow", black, {r: 1, g: 1, b: 0}],
    ["blue", white, {r: 0, g: 0, b: 1}], ["red-explicit-black", black, red], ["black-explicit-red", red, black]
  ] as const;
  let control: Awaited<ReturnType<typeof convert>> | undefined;
  for (const [name, textColor, fillColor] of cases) {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odp-auto-text-contrast/${name}.odp`, import.meta.url)));
    const display = await convert(input, route);
    control ??= display;
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "MARKER");
    assert.deepEqual(display.glyphs.map(g => g.color), Array(6).fill(textColor), name);
    assert.deepEqual(display.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.bbox, g.matrix, g.advanceWidth, g.outline?.segments]), control.glyphs.map(g => [g.unicode, g.fontName, g.fontSize, g.bbox, g.matrix, g.advanceWidth, g.outline?.segments]), name);
    assert.deepEqual(display.paths.map(p => p.fillColor), [fillColor]);
    assert.deepEqual(display.paths[0]!.segments, [{kind: "rect", x: 72, y: 324, width: 144, height: 144}]);
    assert.equal(display.operations![0]!.kind, "path");
  }
});

it("resolves inherited and default fills without leaking into unfilled frames", async () => {
  const body = frame("Child", '<text:p>A<text:span text:style-name="Red">B<text:span text:style-name="Black">C</text:span>D</text:span>E</text:p>') +
    frame("None", "<text:p>F</text:p>") + frame("", "<text:p>G</text:p>");
  for (const defaults of [false, true]) {
    const display = await convert(deck(body,
      style("Child", "graphic", "", "Parent") + style("None", "graphic", '<style:graphic-properties draw:fill="none"/>', "Parent") +
      style("Red", "text", color("ff0000")) + style("Black", "text", color("000000")),
      defaults ? `<style:default-style style:family="graphic">${fill("000000")}</style:default-style>` : style("Parent", "graphic", fill("000000"))));
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABCDEFG");
    assert.deepEqual(display.glyphs.map(g => g.color), [white, red, black, red, white, black, defaults ? white : black]);
    assert.deepEqual(display.paths.filter(p => p.fillColor).map(p => p.fillColor), defaults ? [black, black] : [black, {r: 0.447059, g: 0.623529, b: 0.811765}]);
  }
});

it("preserves inherited and default explicit text colors on dark frames", async () => {
  const display = await convert(deck(frame("Dark", '<text:p>A</text:p><text:p text:style-name="Child">B<text:span text:style-name="Black">C</text:span>D</text:p>'),
    style("Dark", "graphic", fill("000000")) + style("Child", "paragraph", "", "Parent") + style("Black", "text", color("000000")),
    `<style:default-style style:family="paragraph">${color("000000")}</style:default-style>` + style("Parent", "paragraph", color("ff0000"))));
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABCD");
  assert.deepEqual(display.glyphs.map(g => g.color), [black, red, black, red]);
});

it("uses the pinned LibreOffice luminance boundary and default-shape color exception", async () => {
  // tools/color.hxx at d1c9e0e4: luminance <= 156 is dark, except #729fcf.
  for (const [background, expected] of [["9c9c9c", white], ["9d9d9d", black], ["729fcf", black]] as const) {
    const display = await convert(deck(frame("Fill", "<text:p>A</text:p>"), style("Fill", "graphic", fill(background))));
    assert.deepEqual(display.glyphs[0]!.color, expected, background);
  }
});
