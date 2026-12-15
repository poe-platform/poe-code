import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
const document = (body: string, styles: string, automatic = "") => createStoredZipArchive({
  "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
  "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
});
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync" = "command") {
  const original = input.slice(), files = new Map([["/input.odt", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual(files.get("/input.odt"), original);
    if (route === "command" || route === "file") assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    return PdfDocument.load((route === "async" || route === "sync") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Relative glyph positions recorded from LibreOffice WASM 2.7.2, 18pt aBc deF.
const samples = [
  {family: "Arial", value: "150%", advances: [0, 15.012, 32.994, 46.494, 53.973, 68.985, 83.997]},
  {family: "Times New Roman", value: "150%", advances: [0, 11.961, 29.943, 41.904, 48.654, 62.154, 74.115]},
  {family: "Courier New", value: "150%", advances: [0, 16.2, 32.4, 48.6, 64.8, 81, 97.2]},
  {family: "Arial", value: "75%", advances: [0, 7.506, 16.497, 23.247, 26.987, 34.493, 41.999]},
  {family: "Times New Roman", value: "75%", advances: [0, 5.98, 14.971, 20.952, 24.327, 31.077, 37.057]},
  {family: "Courier New", value: "75%", advances: [0, 8.1, 16.2, 24.3, 32.4, 40.5, 48.6]}
];
for (const route of ["command", "sync"] as const)
for (const sample of route === "sync" ? samples.filter(sample => sample.family === "Arial") : samples) it(`retains ${sample.family} ${sample.value} from automatic, named and span styles (${route})`, async () => {
  const defaults = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${sample.family}" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>`;
  const enabled = `style:text-scale="${sample.value}"`;
  const styles = defaults + style("Base", "paragraph", enabled);
  const automatic = style("Direct", "paragraph", enabled) + style("Child", "paragraph", "", "Base") +
    style("Span", "text", enabled) + style("Reset", "text", 'style:text-scale="100%"') + style("Off", "paragraph", 'style:text-scale="100%"', "Base");
  const body = '<text:p>aBc deF</text:p><text:p text:style-name="Direct">aBc deF</text:p><text:p text:style-name="Child">aBc deF</text:p><text:p><text:span text:style-name="Span">aBc deF</text:span></text:p><text:p text:style-name="Direct"><text:span text:style-name="Reset">aBc deF</text:span></text:p><text:p text:style-name="Off">aBc deF</text:p>';
  const page = (await convert(document(body, styles, automatic), route)).getPage(0).evaluateDisplayList();
  const lines = [...new Set(page.glyphs.map(g => g.baselineY))].map(y => page.glyphs.filter(g => g.baselineY === y));
  assert.equal(lines.length, 6);
  for (const [lineIndex, glyphs] of lines.entries()) {
    assert.equal(glyphs.map(g => g.unicode).join(""), "aBc deF");
    const enabled = lineIndex > 0 && lineIndex < 4;
    for (const [index, glyph] of glyphs.entries()) {
      const original = lines[0]![index]!;
      const scale = enabled ? Number(sample.value.slice(0, -1)) / 100 : 1;
      // The evaluator reports fontSize after the horizontal matrix transform.
      assert.equal(glyph.fontSize / scale, route === "sync" ? original.fontSize : 18); assert.equal(glyph.fontName, original.fontName);
      assert.equal(glyph.matrix[0], scale);
      assert.equal(glyph.matrix[3], original.matrix[3], "vertical scale is unchanged");
      assert.ok(Math.abs((glyph.bbox[3] - glyph.bbox[1]) - (original.bbox[3] - original.bbox[1])) < 0.001);
      assert.deepEqual(glyph.color, original.color);
      if (route !== "sync") assert.deepEqual(glyph.color, {r: 52 / 255, g: 102 / 255, b: 163 / 255});
      const advance = glyph.matrix[4] - glyphs[0]!.matrix[4];
      const expected = route !== "sync" && enabled ? sample.advances[index]! : (original.matrix[4] - lines[0]![0]!.matrix[4]) * scale;
      // Font substitution and Writer twip rounding differ by less than 0.2pt.
      assert.ok(Math.abs(advance - expected) < 0.2, `${lineIndex}:${index}: ${advance} versus ${expected}`);
    }
  }
});
for (const route of ["command", "file", "async", "sync"] as const)
for (const value of route === "command" ? ["150%", "75%"] : ["150%"])
it(`restores nested scaling and adjacent Unicode text (${route}, ${value})`, async () => {
  const styles = '<style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="18pt" fo:color="#3466A3"/></style:default-style>' +
    style("On", "paragraph", `style:text-scale="${value}"`) + style("Span", "text", `style:text-scale="${value}"`) + style("Child", "text", "", "Span") +
    style("Reset", "text", 'style:text-scale="100%"') + style("Zero", "text", 'style:text-scale="100%"');
  const body = '<text:p text:style-name="On">éH<text:span text:style-name="Reset">éH<text:span text:style-name="Child">éH<text:span>éH</text:span></text:span>éH</text:span>éH<text:span text:style-name="Zero">éH</text:span>éH</text:p><text:p>éH</text:p>';
  const glyphs = (await convert(document(body, styles), route)).getPage(0).evaluateDisplayList().glyphs;
  const plain = (await convert(document(body, styles.replaceAll(`style:text-scale="${value}"`, 'style:text-scale="100%"')), route)).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), "éH".repeat(9));
  for (const [index, glyph] of glyphs.entries()) {
    const scale = [0, 2, 3, 5, 7].includes(Math.floor(index / 2)) ? Number(value.slice(0, -1)) / 100 : 1;
    assert.equal(glyph.fontSize / scale, plain[index]!.fontSize); assert.equal(glyph.matrix[5], plain[index]!.matrix[5]); assert.equal(glyph.matrix[3], 1); assert.equal(glyph.fontName, plain[index]!.fontName); assert.deepEqual(glyph.color, plain[index]!.color);
  }
  for (let pair = 0; pair < 9; pair++) {
    const at = pair * 2, distance = glyphs[at + 1]!.matrix[4] - glyphs[at]!.matrix[4];
    const normal = plain[at + 1]!.matrix[4] - plain[at]!.matrix[4];
    const scale = [0, 2, 3, 5, 7].includes(pair) ? Number(value.slice(0, -1)) / 100 : 1;
    assert.equal(glyphs[at]!.matrix[0], scale);
    assert.ok(Math.abs(distance - normal * scale) < 0.03, `${pair}: ${distance} versus ${normal * scale}`);
  }
  for (let index = glyphs.length - 2; index < glyphs.length; index++) {
    assert.deepEqual(glyphs[index]!.matrix, plain[index]!.matrix);
    assert.deepEqual(glyphs[index]!.bbox, plain[index]!.bbox);
  }
});
for (const failure of ["input", "output", "cancel"] as const) it(`preserves horizontal scaling source, previous output and cleanup on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = document('<text:p text:style-name="On">Test</text:p>', style("On", "paragraph", 'style:text-scale="150%"')), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel horizontal scaling conversion");
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

it("retains inherited defaults and resets with one storage cache page", async () => {
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { openRetainedXml } = await import("@poe-code/office-xml");
  const { OfficeXml } = await import("./retained-office-xml.js");
  const { retainOdtFonts } = await import("./retained-odt-fonts.js");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const definitions = '<style:default-style style:family="paragraph"><style:text-properties style:text-scale="150%"/></style:default-style>' +
    style("On", "paragraph", 'style:text-scale="75%"') + style("Off", "paragraph", 'style:text-scale="100%"', "On") +
    style("Child", "paragraph", "", "Off") + style("Absent", "text") + style("Zero", "text", 'style:text-scale="100%"');
  const xml = await openRetainedXml(toByteSource(`<office ${namespaces}><styles>${definitions}</styles>${'<text:p text:style-name="On">A</text:p><text:p text:style-name="Child">B</text:p><text:p>C</text:p><text:span text:style-name="Absent">D</text:span><text:span text:style-name="Zero">E</text:span>'.repeat(20)}</office>`), {signal, workingStorage: {fs, directory: "/"}});
  try {
    const indexed = new OfficeXml(xml, storage, signal);
    await indexed.retain();
    const resolve = await retainOdtFonts(indexed, undefined, storage, signal), actual = [];
    for await (const element of indexed.elements(0, indexed.count, ["p", "span"], true))
      actual.push((await resolve(element, await indexed.name(element.name) === "p" ? "paragraph" : "text")).horizontalScale);
    assert.deepEqual(actual, Array.from({length: 20}, () => [75, 100, 150, undefined, 100]).flat());
    controller.abort(new Error("stop scale retention"));
    await assert.rejects(retainOdtFonts(indexed, undefined, storage, signal), {message: "stop scale retention"});
  } finally {await xml.close(); await storage.close(); await fs.destroy();}
});

for (const route of ["command", "sync"] as const) it(`measures scaled word wrapping without changing line height (${route})`, async () => {
  const text = "éclair aBc deF ".repeat(24).trim(), counts: number[] = [];
  const heights: number[] = [];
  for (const scale of [100, 150, 75]) {
    const input = document(`<text:p text:style-name="Scale">${text}</text:p>`, style("Scale", "paragraph", `style:text-scale="${scale}%"`));
    const pdf = await convert(input, route), lines: string[] = [], baselines: number[] = [];
    for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) {
      if (glyph.baselineY !== baselines.at(-1)) {lines.push(""); baselines.push(glyph.baselineY);}
      lines[lines.length - 1] += glyph.unicode;
      assert.ok(glyph.matrix[4] >= 54 && glyph.matrix[4] + glyph.advanceWidth <= 558.1, "measured line fits the page");
    }
    assert.equal(lines.map(line => line.trim()).join(" "), text);
    counts.push(lines.length); heights.push(baselines[0]! - baselines[1]!);
  }
  assert.ok(counts[1]! > counts[0]! && counts[2]! < counts[0]!, "width controls wrapping");
  assert.deepEqual(heights, [heights[0], heights[0], heights[0]]);
});

it("keeps the buffered heading font when a nested span only changes width", async () => {
  const plain = (await convert(document('<text:h>aBc deF</text:h>', ""), "sync")).getPage(0).evaluateDisplayList().glyphs;
  const scaled = (await convert(document('<text:h><text:span text:style-name="Scale">aBc deF</text:span></text:h>', style("Scale", "text", 'style:text-scale="150%"')), "sync")).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(scaled.length, plain.length);
  for (const [index, glyph] of scaled.entries()) {
    assert.equal(glyph.fontName, plain[index]!.fontName);
    assert.equal(glyph.fontSize / 1.5, plain[index]!.fontSize);
    assert.equal(glyph.matrix[3], plain[index]!.matrix[3]);
  }
});
