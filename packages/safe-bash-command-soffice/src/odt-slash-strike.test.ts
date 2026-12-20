import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeCli, runSofficeFileCli } from "./index.js";

import references from "./fixtures/odt-slash-strike.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function document(family: string, kind: "single" | "double" | "bold", lineStyle: "slash" | "solid" | "plain", size = 18, bodyText?: string) {
  const strike = lineStyle === "plain" ? 'style:text-line-through-style="none"' : `style:text-line-through-style="solid" ${lineStyle === "slash" ? 'style:text-line-through-text="/"' : ""} style:text-line-through-type="${kind === "double" ? "double" : "single"}" style:text-line-through-width="${kind === "bold" ? "bold" : "auto"}"`;
  const sibling = `style:text-line-through-style="solid" style:text-line-through-type="${kind === "double" ? "single" : "double"}" style:text-line-through-width="auto"`;
  const off = 'style:text-line-through-style="none" style:text-line-through-type="none" style:text-line-through-width="auto"';
  const styles = `<style:default-style style:family="paragraph"><style:text-properties fo:font-family="${family}" fo:font-size="${size}pt" fo:color="#3466A3"/></style:default-style>` +
    style("Base", "paragraph", sibling) + style("Named", "paragraph", strike) + style("OffP", "paragraph", off, "Named") +
    style("On", "text", strike) + style("Off", "text", off, "On") + style("Reset", "text", sibling, "On");
  const automatic = style("Direct", "paragraph", strike) + style("Child", "paragraph", "", "Named") +
    style("Override", "paragraph", strike, "Base");
  const body = bodyText === undefined ? '<text:p>P</text:p><text:p text:style-name="Direct">A</text:p><text:p text:style-name="Child">C</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Off">B</text:span>C</text:span></text:p>' +
    '<text:p text:style-name="Override">A</text:p><text:p text:style-name="Base">S</text:p><text:p text:style-name="OffP">B</text:p>' +
    '<text:p text:style-name="Direct">A<text:span text:style-name="Off">B</text:span>C</text:p>' +
    '<text:p><text:span text:style-name="On">A<text:span text:style-name="Reset">S</text:span>C</text:span></text:p>' : `<text:p text:style-name="Direct">${bodyText}</text:p>`;
  return createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${namespaces}><office:automatic-styles>${automatic}</office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`),
    "styles.xml": encode(`<office:document-styles ${namespaces}><office:styles>${styles}</office:styles></office:document-styles>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const original = input.slice();
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.odt", input], ["/input.pdf", encode("previous PDF")]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.odt"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    let diagnostic = "";
    try {
      await writeFuseFile(fs, "/input.odt", input);
      await writeFuseFile(fs, "/input.pdf", encode("previous PDF"));
      const result = route === "file" ? await runSofficeFileCli(["--headless", "--convert-to", "pdf", "/input.odt"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}}) : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  assert.deepEqual(input, original);
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), 1);
  return pdf.getPage(0).evaluateDisplayList();
}

// LibreOffice WASM 2.7.2 paints slash glyphs over the original body,
// using the selected font and clipping each continuous decorated run.
for (const route of ["command", "sync"] as const)
for (const [family, kind] of [["Arial", "single"], ["Times New Roman", "single"], ["Courier New", "single"], ["Arial", "double"], ["Arial", "bold"]] as const)
it(`renders slash strikes through inheritance and nested resets (${family}, ${kind}, ${route})`, async () => {
  const actual = await convert(document(family, kind, "slash"), route);
  const ordinary = await convert(document(family, kind, "solid"), route);
  const body = actual.glyphs.filter(glyph => glyph.unicode !== "/");
  assert.deepEqual(body.map(({textShow: _show, ...glyph}) => glyph), ordinary.glyphs.map(({textShow: _show, ...glyph}) => glyph), "decoration preserves original glyphs and layout");
  assert.equal(body.map(glyph => glyph.unicode).join(""), "PACABCASBABCASC");
  const marks = actual.glyphs.filter(glyph => glyph.unicode === "/");
  assert.ok(marks.length > 0, "slash markers must be painted");
  for (const glyph of body) {
    const strokes = actual.paths.filter(path => {
      const [start, end] = path.segments;
      const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
      return start?.kind === "move" && end?.kind === "line" && start.x < middle && end.x > middle && start.y > glyph.baselineY && start.y < glyph.baselineY + 9;
    });
    assert.equal(strokes.length, glyph.unicode === "S" ? (kind === "double" ? 1 : 2) : 0, "only ordinary siblings retain lines");
    const on = glyph.unicode === "A" || glyph.unicode === "C";
    const middle = glyph.matrix[4] + glyph.advanceWidth / 2;
    assert.equal(marks.some(mark => {
      if (Math.abs(mark.baselineY - glyph.baselineY) > 0.001) return false;
      const clip = mark.clipPaths?.at(-1);
      assert.ok(clip);
      const segments = "segments" in clip ? clip.segments : clip;
      const xs = segments.flatMap(segment => segment.kind === "move" || segment.kind === "line" ? [segment.x] : segment.kind === "rect" ? [segment.x, segment.x + segment.width] : []);
      return Math.min(...xs) < middle && middle < Math.max(...xs);
    }), on, `clip coverage at ${glyph.unicode}`);
    assert.equal(marks.some(mark => Math.abs(mark.baselineY - glyph.baselineY) < 0.001 && Math.abs(mark.matrix[4] - glyph.matrix[4]) < 0.11), on, `marker at ${glyph.unicode}`);
  }
  if (kind !== "single") assert.deepEqual(marks, (await convert(document(family, "single", "slash"), route)).glyphs.filter(glyph => glyph.unicode === "/"), "slash overrides ordinary weight and double type");
});

it("preserves slash-strike input and previous output when the PDF exceeds its limit", async () => {
  const input = document("Arial", "bold", "slash"), previous = encode("previous PDF"), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: {maxOutputBytes: 1}}).execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {},
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const route of ["command", "sync"] as const) for (const reference of references)
it(`repeats clipped slash glyphs (${route}, ${reference.family}, ${reference.size}pt, ${reference.text})`, async () => {
    const {family, size, text, count, width, ascent, descent} = reference;
    const actual = await convert(document(family, "single", "slash", size, text), route);
    const plain = await convert(document(family, "single", "plain", size, text), route);
    const body = actual.glyphs.filter(glyph => glyph.unicode !== "/");
    assert.deepEqual(body.map(({textShow: _show, ...glyph}) => glyph), plain.glyphs.map(({textShow: _show, ...glyph}) => glyph));
    const marks = actual.glyphs.filter(glyph => glyph.unicode === "/");
    assert.equal(marks.length, count, `${family} ${size}pt ${text}`);
    assert.equal(actual.paths.length, 0, "marker replaces ordinary lines");
    const first = marks[0]!;
    assert.ok(first.fontName?.includes(family === "Arial" ? "LiberationSans" : family === "Times New Roman" ? "LiberationSerif" : "LiberationMono"));
    assert.equal(first.fontSize, size);
    assert.deepEqual(first.color, body[0]!.color);
    assert.equal(first.baselineY, body[0]!.baselineY);
    assert.ok(Math.abs(first.matrix[4] - body[0]!.matrix[4]) < 0.11);
    for (const [index, mark] of marks.entries()) {
      assert.equal(mark.fontName, first.fontName);
      assert.equal(mark.fontSize, size);
      assert.ok(Math.abs(mark.matrix[4] - first.matrix[4] - index * first.advanceWidth) < 0.001, "continuous marker phase across spaces");
      const clip = mark.clipPaths?.at(-1);
      assert.ok(clip, "every marker is clipped");
      const segments = "segments" in clip ? clip.segments : clip;
      const points = segments.flatMap(segment => segment.kind === "move" || segment.kind === "line" ? [[segment.x, segment.y]] : segment.kind === "rect" ? [[segment.x, segment.y], [segment.x + segment.width, segment.y + segment.height]] : []);
      const xs = points.map(point => point[0]!), ys = points.map(point => point[1]!);
      assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - width) < 0.11, `clip width ${family} ${size}pt ${text}`);
      assert.ok(Math.abs(Math.max(...ys) - first.baselineY - ascent) < 0.11);
      assert.ok(Math.abs(first.baselineY - Math.min(...ys) - descent) < 0.11);
    }
});

for (const route of ["async", "file"] as const) it(`preserves slash strikes through the ${route} API`, async () => {
  const input = document("Arial", "single", "slash", 18, "Repeated text");
  assert.deepEqual(await convert(input, route), await convert(input, "command"));
});
