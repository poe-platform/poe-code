import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function document(body: string, size: number, position: string, styles = "") {
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles><style:style style:name="Child" style:family="text" style:parent-style-name="Position"/><style:style style:name="Normal" style:family="text" style:parent-style-name="Position"><style:text-properties style:text-position="0% 100%"/></style:style></office:automatic-styles><office:body><office:text><text:p>${body}</text:p><text:p>Next</text:p></office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="${size}pt"/></style:default-style><style:style style:name="Position" style:family="text"><style:text-properties style:text-position="${position}"/></style:style>${styles}</office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return {height: pdf.getPage(0).height, glyphs: pdf.getPage(0).evaluateDisplayList().glyphs, paths: pdf.getPage(0).evaluateDisplayList().paths};
  } finally { await fs.destroy(); }
}
const close = (actual: number, expected: number, label: string, tolerance = 0.01) => assert.ok(Math.abs(actual - expected) < tolerance, `${label}: ${actual} != ${expected}`);

// Recorded LibreOffice WASM 24.8.8.0.0, @matbee/libreoffice-converter 2.7.2,
// source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Coordinates measured from page top.
{
  for (const [name, size, baseline, marker, next, advance] of [
    ["negative", 8.4, 65.25, 68.7, 81.75, 35.94],
    ["positive", 8.4, 65.35, 61.9, 79.15, 35.94],
    ["zero", 12, 65.25, 65.25, 79.05, 51.34],
    ["zero50", 6, 65.25, 65.25, 79.05, 25.65],
    ["zero70", 8.4, 65.25, 65.25, 79.05, 35.95],
    ["zerodefault", 12, 65.25, 65.25, 79.05, 51.34]
  ] as const) test(`ODT numeric ${name} position matches recorded WASM geometry (command)`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-numeric-position/odt-numeric-position-${name}.odt`, import.meta.url)));
    const {height, glyphs} = await convert(input, "command");
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before MARKER AfterAfter");
    for (const [index, glyph] of glyphs.entries()) {
      const shifted = index >= 7 && index < 13;
      close(glyph.fontSize, shifted ? size : 12, "font size");
      close(height - glyph.baselineY, index >= 19 ? next : shifted ? marker : baseline, "baseline");
    }
    close(glyphs[13]!.matrix[4] - glyphs[7]!.matrix[4], advance, "following-run advance", 0.02);
  });
  for (const size of [12, 24]) for (const [position, offset, scale] of [
    ["-25% 70%", -25, 70], ["25% 70%", 25, 70], ["0% 100%", 0, 100],
    ["0% 50%", 0, 50], ["0% 70%", 0, 70], ["0%", 0, 100]
  ] as const) test(`ODT numeric ${position} inherits and resets at ${size}pt (command)`, async () => {
    const {glyphs} = await convert(document('A<text:span text:style-name="Child">B<text:span>C</text:span><text:span text:style-name="Normal">D</text:span>E</text:span>F', size, position), "command");
    assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFNext");
    const rise = offset / 25 * (size === 12 ? 3.45 : 6.9);
    for (const [index, glyph] of glyphs.slice(0, 6).entries()) {
      const shifted = "BCE".includes(glyph.unicode);
      close(glyph.fontSize, shifted ? size * scale / 100 : size, glyph.unicode);
      close(glyph.baselineY - glyphs[0]!.baselineY, shifted ? rise : 0, "nested baseline");
      if (index) close(glyph.matrix[4] - glyphs[index - 1]!.matrix[4], glyphs[index - 1]!.fontSize * [0.667, 0.667, 0.722, 0.722, 0.667][index - 1]!, "nested advance");
    }
    // The existing 24pt paragraph ascent differs from the combined font band by one twip.
    close(glyphs[0]!.baselineY - glyphs[6]!.baselineY, offset < 0 ? size === 12 ? 16.5 : 32.95 : size === 12 ? 13.8 : 27.6, "following paragraph", size === 24 ? 0.06 : 0.01);
  });
}
for (const [position, scale, rise] of [["10% 100%", 12, 1.35], ["-50% 80%", 9.6, -6.9], ["+25% 70%", 8.4, 3.45]] as const) test(`ODT numeric offset and scale are independent: ${position}`, async () => {
  const {glyphs} = await convert(document('A<text:span text:style-name="Child">B</text:span>C', 12, position), "command");
  close(glyphs[1]!.fontSize, scale, "independent scale");
  close(glyphs[1]!.baselineY - glyphs[0]!.baselineY, rise, "independent offset");
});
test("ODT numeric shifts retain reduced advances and line height when wrapping", async () => {
  const input = document('<text:span text:style-name="Child">MARKER</text:span> normal '.repeat(24), 12, "-25% 70%");
  const {glyphs} = await convert(input, "command");
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), "MARKERnormal".repeat(24) + "Next");
  const markers = glyphs.filter(g => g.unicode === "M");
  const lines = [...new Set(markers.map(g => g.baselineY))];
  assert.ok(lines.length > 1);
  assert.ok(markers.every(g => g.fontSize === 8.4));
  for (let i = 1; i < lines.length; i++) close(lines[i - 1]! - lines[i]!, 16.5, "wrapped line height");
  assert.ok(glyphs.every(g => g.bbox[0] >= 54 && g.bbox[2] <= 558.01));
});
for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`ODT numeric position preserves source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    const input = document('A<text:span text:style-name="Child">B</text:span>C', 12, "-25.5% 70%"), previous = encode("previous PDF");
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel numeric text position");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally { await fs.destroy(); }
});

test("ODT opposite numeric offsets combine line bounds and preserve highlighting", async () => {
  const styles = '<style:style style:name="Down" style:family="text" style:parent-style-name="Position"><style:text-properties style:text-position="-25% 70%" fo:background-color="#ffff00"/></style:style>';
  const {glyphs, paths} = await convert(document('A <text:span text:style-name="Child">B</text:span> <text:span text:style-name="Down">C</text:span> D', 12, "25% 70%", styles), "command");
  assert.equal(glyphs.map(g => g.unicode).join(""), "A B C DNext");
  close(glyphs[2]!.fontSize, 8.4, "raised size");
  close(glyphs[4]!.fontSize, 8.4, "lowered size");
  close(glyphs[2]!.baselineY - glyphs[0]!.baselineY, 3.45, "rise");
  close(glyphs[4]!.baselineY - glyphs[0]!.baselineY, -3.45, "drop");
  close(glyphs[0]!.baselineY - glyphs[7]!.baselineY, 16.5, "combined line height");
  assert.equal(paths.length, 1, "numeric-position flag preserves the highlight payload");
});

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports normalize the first
// percentage to the nearest integer, with ties away from zero. Fraction/integer
// pairs have identical glyphs and rasters in each of these five style placements.
for (const [fraction, integer] of [
  ["25.4% 70%", "25% 70%"], ["25.5% 70%", "26% 70%"],
  ["-25.5% 70%", "-26% 70%"], ["25.5%", "26%"]
] as const) for (const placement of ["paragraph", "inherited", "span", "nested", "reset"]) {
  test(`ODT fractional offset ${fraction} matches ${integer} in ${placement}`, async () => {
    const input = (position: string) => createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>
        <style:style style:name="P" style:family="paragraph" style:parent-style-name="Base">${placement === "paragraph" || placement === "reset" ? `<style:text-properties style:text-position="${placement === "reset" ? "0% 100%" : position}"/>` : ""}</style:style>
        <style:style style:name="T" style:family="text"><style:text-properties style:text-position="${position}"/></style:style>
        <style:style style:name="Normal" style:family="text"><style:text-properties style:text-position="0% 100%"/></style:style>
        </office:automatic-styles><office:body><office:text><text:p text:style-name="P">${placement === "span" ? 'A<text:span text:style-name="T">B</text:span>C' : placement === "nested" ? '<text:span text:style-name="T">A<text:span text:style-name="Normal">B</text:span>C</text:span>' : "ABC"}</text:p></office:text></office:body></office:document-content>`),
      "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt"${placement === "inherited" || placement === "reset" ? ` style:text-position="${position}"` : ""}/></style:style></office:styles></office:document-styles>`)
    });
    const expected = await convert(input(integer), "command");
    const actual = await convert(input(fraction), "command");
    assert.deepEqual(actual, expected);
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABC");
    for (const glyph of actual.glyphs) {
      const shifted = placement === "span" ? glyph.unicode === "B" : placement === "nested" ? glyph.unicode !== "B" : placement !== "reset";
      assert.equal(glyph.fontSize, shifted ? fraction.includes("70%") ? 12.6 : 10.4 : 18);
    }
    if (placement === "nested") assert.equal(actual.glyphs[0]!.baselineY, actual.glyphs[2]!.baselineY, "position resumes after normal span");
  });
}
for (const [fraction, integer, rise] of [
  ["25.4% 70%", "25% 70%", 5.15], ["25.5% 70%", "26% 70%", 5.35], ["25.6% 70%", "26% 70%", 5.35],
  ["-25.4% 70%", "-25% 70%", -5.15], ["-25.5% 70%", "-26% 70%", -5.35], ["-25.6% 70%", "-26% 70%", -5.35],
  ["0.5% 100%", "1% 100%", 0.2], ["-0.5% 100%", "-1% 100%", -0.2]
] as const) test(`ODT signed offset boundary ${fraction} rounds away from zero`, async () => {
  const body = 'A<text:span text:style-name="Child">B</text:span>C';
  const actual = await convert(document(body, 18, fraction), "command");
  assert.deepEqual(actual, await convert(document(body, 18, integer), "command"));
  close(actual.glyphs[1]!.baselineY - actual.glyphs[0]!.baselineY, rise, "rounded baseline");
});

test("ODT fractional positions reach file and asynchronous map SDK rendering", async () => {
  const input = document('A<text:span text:style-name="Child">B</text:span>C', 18, "25.5% 70%");
  const expected = await convert(input, "command");
  assert.deepEqual(await convert(input, "file"), expected);
  const files = new Map([["/input.odt", input]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.odt"), input);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  assert.deepEqual(pdf.getPage(0).evaluateDisplayList().glyphs, expected.glyphs);
  close(expected.glyphs[1]!.fontSize, 12.6, "SDK positioned font size");
  close(expected.glyphs[1]!.baselineY - expected.glyphs[0]!.baselineY, 5.35, "SDK rounded baseline");
});
