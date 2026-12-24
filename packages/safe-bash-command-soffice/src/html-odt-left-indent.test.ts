import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import samples from "./fixtures/html-docx-left-indent.json" with {type: "json"};

// Shared inputs recorded with @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. ODT records 24pt
// as approximately 0.3335in; first-line 12/18/-18pt as 0.1665/0.25/-0.25in.
// The reference ODT rereads preserve these relative line starts exactly.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function indents(output: Uint8Array): number[][] {
  const parts = readZipArchiveEntries(output), content = parseXml(decode(parts.get("content.xml")));
  const styles = new Map([...elements(parseXml(decode(parts.get("styles.xml")))), ...elements(content)]
    .filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const resolve = (name: string | undefined, property: string): number => {
    const style = styles.get(name);
    if (!style) return 0;
    const properties = style.children.find(node => node.name === "style:paragraph-properties");
    const value = properties && attr(properties, property);
    return value === undefined ? resolve(attr(style, "style:parent-style-name"), property) : odtLength(value);
  };
  return [...elements(content)].filter(node => node.name === "text:p" || node.name === "text:h")
    .map(node => ["fo:margin-left", "fo:text-indent"].map(property => resolve(attr(node, "text:style-name"), property)));
}

for (const sample of samples) test(`HTML ODT retains left and signed first-line indentation: ${sample.name}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(indents(files.get("/input.odt")!), [[0, 0], [sample.left / 20, sample.firstLine / 20], [0, 0]]);
  assert.deepEqual(input, original);
  const reread = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  assert.ok(lines.length > 3, "target wraps naturally");
  const texts = lines.map(line => line.map(g => g.unicode).join(""));
  assert.deepEqual([texts[0], texts.slice(1, -1).map(text => text.trimEnd()).join(" "), texts.at(-1)], sample.texts);
  const origin = lines[0]![0]!.matrix[4];
  for (const [index, line] of lines.slice(1, -1).entries()) {
    const expected = (sample.left + (index === 0 ? sample.firstLine : 0)) / 20;
    assert.ok(Math.abs(line[0]!.matrix[4] - origin - expected) < 0.02, `line ${index}: expected relative x ${expected}`);
  }
  assert.ok(Math.abs(lines.at(-1)![0]!.matrix[4] - origin) < 0.02);
});

for (const route of ["command", "file"] as const) test(`HTML ODT indentation through ${route}`, async () => {
  const sample = samples.find(sample => sample.name === (route === "command" ? "left24-indent-18" : "left0-indent18"))!;
  const fs = createMemoryFuseFileSystem(), input = encode(sample.html);
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.html"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(indents(await readFuseFile(fs, "/output/input.odt")), [[0, 0], [sample.left / 20, sample.firstLine / 20], [0, 0]]);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("HTML ODT keeps fractional nested margins, headings and explicit resets", async () => {
  const files = new Map([["/input.html", encode('<div style="margin-left:28.35pt"><h2>Heading</h2><p>Inherited</p>' +
    '<p style="margin-left:28.35pt">Nested</p><p style="margin-left:0pt">Reset</p></div><p>After</p>')]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(indents(files.get("/input.odt")!), [[28.35, 0], [28.35, 0], [56.7, 0], [28.35, 0], [0, 0]]);
});

test("HTML ODT keeps distinct signed first-line styles, inheritance and explicit resets", async () => {
  const files = new Map([["/input.html", encode('<div style="text-indent:12pt"><h2>Heading</h2><p>Inherited</p>' +
    '<p style="text-indent:-18pt">Hanging</p><p style="text-indent:0pt">Reset</p>' +
    '<p style="text-indent:18pt">Positive</p><p>Inherited again</p></div><p>After</p>')]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(indents(files.get("/input.odt")!), [[0, 12], [0, 12], [0, -18], [0, 0], [0, 18], [0, 12], [0, 0]]);
});

test("HTML ODT adds indentation without replacing existing styles or page geometry", async () => {
  const outputs = [];
  for (const left of [0, 24]) {
    const html = '<p></p><table><tr><td>Cell</td></tr></table>' +
      `<p lang="fr-FR" style="border-left:2pt solid #cc0000;${left ? `margin-left:${left}pt;text-indent:-18pt` : ""}">Before <b>bold</b></p>` +
      `<pre${left ? ` style="margin-left:${left}pt;text-indent:12pt"` : ""}> A  B </pre><p>After</p>`;
    const files = new Map([["/input.html", encode(html)]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(indents(files.get("/input.odt")!), [[0, 0], [left, left ? -18 : 0], [left, left ? 12 : 0], [0, 0]]);
    outputs.push(readZipArchiveEntries(files.get("/input.odt")!));
  }
  const [plain, indented] = outputs;
  const original = [...elements(parseXml(decode(plain!.get("content.xml"))))];
  const updated = [...elements(parseXml(decode(indented!.get("content.xml"))))];
  for (const index of [1, 2]) {
    const paragraph = updated.filter(node => node.name === "text:p")[index]!;
    const style = updated.find(node => node.name === "style:style" && attr(node, "style:name") === attr(paragraph, "text:style-name"))!;
    const originalName = attr(original.filter(node => node.name === "text:p")[index]!, "text:style-name");
    const originalStyle = original.find(node => node.name === "style:style" && attr(node, "style:name") === originalName);
    assert.equal(attr(style, "style:parent-style-name"), originalName?.startsWith("HtmlParagraph") ? attr(originalStyle!, "style:parent-style-name") : originalName);
  }
  for (const node of original.filter(node => node.name === "style:style" && !attr(node, "style:name")?.startsWith("HtmlParagraph"))) {
    assert.deepEqual(updated.find(candidate => candidate.name === "style:style" && attr(candidate, "style:name") === attr(node, "style:name")), node);
  }
  plain!.delete("content.xml"); indented!.delete("content.xml");
  assert.deepEqual(indented, plain, "page geometry and every other package part remain unchanged");
});
