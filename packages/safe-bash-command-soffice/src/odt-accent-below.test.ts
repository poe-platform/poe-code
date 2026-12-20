import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync } from "./index.js";
import measurements from "./fixtures/odt-emphasis/accent-below-metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles><office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="8.5in" fo:page-height="11in" fo:margin="0.75in"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles></office:document-styles>`)
});
async function convert(input: Uint8Array, route: "command" | "sync") {
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let stderr = "";
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(files.get("/input.odt"), original);
    if (route === "command") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, tolerance = 0.051) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual}, expected ${expected}`);
}

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Check shape, position and line reserve; exact cross-renderer raster parity is not asserted.
for (const sample of measurements)
it(`retains accent below emphasis and style resets (${sample.family})`, async () => {
  const route = "command";
  const base = `fo:font-family="${sample.family}" fo:font-size="18pt" fo:color="#3466A3"`;
  const enabled = 'style:text-emphasize="accent below"', off = 'style:text-emphasize="none"';
  const plain = await convert(document('<text:p text:style-name="Base">Test</text:p>', style("Base", "paragraph", base)), route);
  for (const mode of ["plain", "direct", "inherited", "span", "reset", "off", "sibling", "over-sibling", "sibling-reset"]) {
    const accent = ["direct", "inherited", "span", "over-sibling"].includes(mode), marked = accent || mode === "sibling" || mode === "sibling-reset";
    const styles = style("Base", "paragraph", base + (mode === "inherited" || mode === "off" ? ` ${enabled}` : mode.includes("sibling") ? ' style:text-emphasize="dot above"' : ""));
    const automatic = style("P", "paragraph", mode === "direct" || mode === "reset" || mode === "over-sibling" || mode === "sibling-reset" ? enabled : mode === "off" ? off : "", "Base") + style("T", "text", mode === "span" ? enabled : mode === "sibling-reset" ? 'style:text-emphasize="dot above"' : off);
    const body = `<text:p text:style-name="P">${mode === "span" || mode === "reset" || mode === "sibling-reset" ? '<text:span text:style-name="T">Test</text:span>' : "Test"}</text:p>`;
    const actual = await convert(document(body, styles, automatic), route);
    assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Test");
    assert.equal(actual.paths.length, marked ? 4 : 0, mode);
    for (const [index, glyph] of actual.glyphs.entries()) {
      const control = plain.glyphs[index]!;
      assert.equal(glyph.fontName, control.fontName); assert.equal(glyph.fontSize, 18);
      assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
      close(glyph.matrix[4], control.matrix[4], 1e-8);
      close(glyph.advanceWidth, control.advanceWidth, 1e-8);
      close(792 - glyph.baselineY, mode === "sibling" || mode === "sibling-reset" ? sample.siblingBaseline : sample.baseline);
    }
    for (const [index, path] of actual.paths.entries()) {
      assert.deepEqual(path.fillColor, actual.glyphs[index]!.color);
      assert.equal(path.segments.filter(s => s.kind === "close").length, 1, "filled accent or sibling dot");
      if (!accent) continue;
      assert.equal(path.segments.filter(s => s.kind === "cubic").length, 7, "curved accent rather than a round mark");
      assert.equal(path.segments.filter(s => s.kind === "line").length, 2);
      const points = path.segments.flatMap(s => "x" in s ? [[s.x, 792 - s.y]] : []);
      const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
      for (let edge = 0; edge < 4; edge++) close(bounds[edge]!, sample.marks[index]![edge]!, 0.2);
    }
  }
});

for (const route of ["command", "sync"] as const)
it(`restores accents after nested resets and reserves the following line (${route})`, async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt"/></style:default-style>' +
    style("On", "text", 'style:text-emphasize="accent below"') + style("Off", "text", 'style:text-emphasize="none"');
  const body = '<text:p>Before <text:span text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:span> After</text:p><text:p>Following</text:p>';
  const actual = await convert(document(body, styles), route), plain = await convert(document(body, styles.replace("accent below", "none")), route);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "Before ABC AfterFollowing");
  assert.equal(actual.paths.length, 2);
  for (const [index, path] of actual.paths.entries()) {
    assert.equal(path.segments.filter(s => s.kind === "close").length, 1);
    assert.equal(path.segments.filter(s => s.kind === "cubic").length, 7);
    const glyph = actual.glyphs[index === 0 ? 7 : 9]!;
    const points = path.segments.flatMap(s => "x" in s ? [s] : []);
    const center = (Math.min(...points.map(p => p.x)) + Math.max(...points.map(p => p.x))) / 2;
    assert.ok(center > glyph.matrix[4] && center < glyph.matrix[4] + glyph.advanceWidth);
    assert.ok(Math.max(...points.map(p => p.y)) < glyph.baselineY);
  }
  close(plain.glyphs[0]!.baselineY - actual.glyphs[0]!.baselineY, 0);
  if (route === "command") close(792 - actual.glyphs[16]!.baselineY, 96.650024);
  close(plain.glyphs[16]!.baselineY - actual.glyphs[16]!.baselineY, 5.05);
});

for (const failure of ["output", "cancel"] as const)
it(`keeps accent emphasis conversion atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", 'style:text-emphasize="accent below"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel accent emphasis");
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const command = createSofficeCommand(failure === "output" ? {limits: {maxOutputBytes: 1}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
