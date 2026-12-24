import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive} from "@poe-code/office-package/zip-sync";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import {htmlEditablePackage} from "./html-editable.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-docx-paragraph-background-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), content = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const nodes = [...elements(content)];
  const styles = new Map([...elements(parseXml(decode(parts.get("styles.xml")))), ...nodes]
    .filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const resolve = (name: string | undefined, family: string, property: string): string | undefined => {
    const style = styles.get(name);
    if (!style) return undefined;
    return attr(style.children.find(node => node.name === `style:${family}-properties`), property)
      ?? resolve(attr(style, "style:parent-style-name"), family, property);
  };
  const characters = (node: XmlElement, inherited: string | null = null): {text: string; color: string | null}[] => {
    const fill = resolve(attr(node, "text:style-name"), "text", "fo:background-color");
    const color = fill === "transparent" ? null : fill?.slice(1).toUpperCase() ?? inherited;
    if (node.name === "text:s") return [..." ".repeat(Number(attr(node, "text:c") ?? 1))].map(text => ({text, color}));
    return node.content.flatMap(c => c.kind === "element" ? characters(c, color) : c.kind === "text" || c.kind === "cdata" ? [...c.text].map(text => ({text, color})) : []);
  };
  return {parts, characters, paragraphs: nodes.filter(node => node.name === "text:p" || node.name === "text:h"),
    property: (paragraph: XmlElement, name: string) => resolve(attr(paragraph, "text:style-name"), "paragraph", name)};
}
const text = "Alpha " + Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;";
function html(rule: string, span: string) {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${style}">Before</p><p style="${style}${rule}">${span ? text.replace("W10", `<span style="background-color:${span}">W10</span>`) : text}</p>` +
    `<p style="${style}">After</p></body></html>`;
}

// The same inputs and resolved fills as the DOCX cases were recorded in ODT
// with @matbee/libreoffice-converter 2.7.2 WASM and pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Standard paragraph background alone
// preserves the full-width fill; no LibreOffice graphic-fill extension is needed.
for (const sample of cases) test(`HTML ODT retains recorded paragraph background: ${sample.name}`, async () => {
  const input = encode(html(sample.rule, sample.span)), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const output = await readFuseFile(fs, "/output/input.odt");
    const {parts, paragraphs, property, characters} = inspect(output);
    assert.deepEqual(paragraphs.map(p => property(p, "fo:background-color")?.slice(1).toUpperCase() ?? null), [null, sample.paragraphFill, null]);
    assert.deepEqual(paragraphs.map(p => characters(p).map(c => c.text).join("")), ["Before", text, "After"]);
    // The pinned Pandoc predates its separate span-background fix. Preserve
    // its inline output; the direct writer control below checks colored spans.
    const control = new Map([["/unshaded.html", encode(html(sample.rule.split(";").filter(rule => !rule.startsWith("background-color:")).join(";"), sample.span))]]);
    const unshadedResult = await runSofficeCli(["--convert-to", "odt", "/unshaded.html"], control);
    assert.equal(unshadedResult.exitCode, 0, unshadedResult.stderr);
    const unshaded = inspect(control.get("/unshaded.odt")!);
    assert.deepEqual(paragraphs.flatMap(p => characters(p)), unshaded.paragraphs.flatMap(p => unshaded.characters(p)));

    // Remove only the paragraph property. Text, span fill and every other
    // layout property must survive independently on PDF reread.
    parts.set("content.xml", encode(decode(parts.get("content.xml")).replaceAll(` fo:background-color="#${sample.paragraphFill?.toLowerCase()}"`, "")));
    await writeFuseFile(fs, "/input.odt", output);
    await writeFuseFile(fs, "/control.odt", createStoredZipArchive(Object.fromEntries(parts)));
    const reread = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.odt", "/control.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(reread.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), baseline = PdfDocument.load(await readFuseFile(fs, "/control.pdf"));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList(), before = baseline.getPage(0).evaluateDisplayList();
    assert.deepEqual(display.glyphs, before.glyphs);
    const lines = [...new Set(display.glyphs.map(g => g.baselineY))];
    assert.ok(lines.length > 3, "target wraps naturally");
    const bounds = (path: typeof display.paths[number]) => {
      const points = path.segments.flatMap(s => s.kind === "rect" ? [[s.x, s.y], [s.x + s.width, s.y + s.height]] : s.kind === "move" || s.kind === "line" ? [[s.x, s.y]] : []);
      return {left: Math.min(...points.map(p => p[0]!)), right: Math.max(...points.map(p => p[0]!)), bottom: Math.min(...points.map(p => p[1]!)), top: Math.max(...points.map(p => p[1]!))};
    };
    const backgrounds = display.paths.filter(p => bounds(p).right - bounds(p).left > 100);
    assert.equal(backgrounds.length, sample.paragraphFill ? 1 : 0);
    for (const path of backgrounds) {
      const rect = bounds(path);
      const inset = sample.name === "paragraph-inset";
      assert.ok(Math.abs(rect.left - (53.95 + (inset ? 24 : 0))) < 0.01);
      assert.ok(Math.abs(rect.right - (557.95 - (inset ? 48 : 0))) < 0.01);
      const glyphs = display.glyphs.filter(g => g.baselineY >= rect.bottom && g.baselineY < rect.top);
      assert.ok(glyphs.length > 0);
      assert.ok(!glyphs.map(g => g.unicode).join("").includes("Before"));
      assert.ok(!glyphs.map(g => g.unicode).join("").includes("After"));
      assert.ok(rect.right > glyphs.at(-1)!.matrix[4] + 7.2, "fill extends beyond the last word");
      for (const [i, channel] of (["r", "g", "b"] as const).entries()) {
        assert.ok(Math.abs(path.fillColor![channel] - Number.parseInt(sample.paragraphFill!.slice(i * 2, i * 2 + 2), 16) / 255) < 0.00001);
      }
    }
    assert.deepEqual(display.paths.filter(p => !backgrounds.includes(p)), before.paths, "inline paint survives independently");
  } finally {await fs.destroy();}
});

test("ODT paragraph backgrounds preserve independent text colors, transparent spans and sibling properties", () => {
  // Standard ODT properties recorded for yellow paragraphs with blue and
  // transparent spans. The paragraph adapter must not rewrite text styles.
  const namespaces = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const content = `<office:document-content ${namespaces}><office:automatic-styles>` +
    '<style:style style:name="Base" style:family="paragraph"><style:paragraph-properties fo:keep-with-next="always"/></style:style>' +
    '<style:style style:name="Blue" style:family="text"><style:text-properties fo:background-color="#cceeff" fo:font-weight="bold"/></style:style>' +
    '<style:style style:name="Clear" style:family="text"><style:text-properties fo:background-color="transparent" fo:font-style="italic"/></style:style>' +
    '</office:automatic-styles><office:body><office:text><text:p text:style-name="Base">A<text:span text:style-name="Blue">B<text:span text:style-name="Clear">C</text:span>D</text:span>E</text:p></office:text></office:body></office:document-content>';
  const input = createStoredZipArchive({"content.xml": encode(content), "styles.xml": encode(`<office:document-styles ${namespaces}/>`)});
  const outputs = [];
  for (const fill of ["ffee99", "cceeff", ""]) {
    const source = parseHtmlBlocks('<p lang="fr-FR" style="margin-top:12pt;margin-bottom:24pt;margin-left:18pt;margin-right:36pt;line-height:14pt;text-align:center">ABCDE</p>', false);
    source[0]!.paragraphFill = fill;
    const output = inspect(htmlEditablePackage(input, source, "odt", new AbortController().signal));
    const paragraph = output.paragraphs[0]!;
    assert.equal(output.property(paragraph, "fo:background-color"), fill ? `#${fill}` : "transparent");
    for (const [name, value] of [["fo:margin-top", "12pt"], ["fo:margin-bottom", "24pt"], ["fo:margin-left", "18pt"],
      ["fo:margin-right", "36pt"], ["fo:text-align", "center"], ["style:line-height-at-least", "14pt"], ["fo:keep-with-next", "always"]]) {
      assert.equal(output.property(paragraph, name!), value);
    }
    assert.deepEqual(output.characters(paragraph), [..."ABCDE"].map((text, i) => ({text, color: i === 1 || i === 3 ? "CCEEFF" : null})));
    const xml = decode(output.parts.get("content.xml"));
    assert.ok(xml.includes('fo:font-weight="bold"'));
    assert.ok(xml.includes('fo:font-style="italic"'));
    assert.ok(xml.includes('fo:language="fr" fo:country="FR"'));
    outputs.push(xml.replace(`fo:background-color="${fill ? `#${fill}` : "transparent"}" fo:margin-top`, 'fo:margin-top'));
  }
  assert.equal(outputs[0], outputs[1]);
  assert.equal(outputs[1], outputs[2]);
  assert.equal(decode(readZipArchiveEntries(input).get("content.xml")), content);
});

test("HTML ODT handles background-only paragraphs, distinct colors and transparent resets", async () => {
  const files = new Map([["/input.html", encode('<p>Before</p><p style="background-color:#ffee99">Yellow</p>' +
    '<p style="background-color:#cceeff">Blue</p><p style="background-color:#ffee99;background-color:transparent">Reset</p>' +
    '<p style="background-color:#ffee99">Yellow again</p><p>After</p>')]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {paragraphs, property} = inspect(files.get("/input.odt")!);
  assert.deepEqual(paragraphs.map(p => property(p, "fo:background-color")), [undefined, "#ffee99", "#cceeff", undefined, "#ffee99", undefined]);
});
