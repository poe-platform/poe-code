import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import samples from "./fixtures/html-docx-line-height.json" with {type: "json"};

// Same inputs recorded with @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0 and pinned fonts.
// ODT minimum heights 14/24/32pt serialize as .1945/.3335/.4445in;
// 32px equals 24pt. Actual reference ODT rereads advance by 14/24/32pt.
// Unitless 1.5 and 150% both serialize as fo:line-height="150%"; 200% stays "200%".
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), content = parseXml(decode(parts.get("content.xml")));
  const nodes = [...elements(content)];
  const styles = new Map([...elements(parseXml(decode(parts.get("styles.xml")))), ...nodes]
    .filter(node => node.name === "style:style").map(node => [attr(node, "style:name"), node]));
  const resolve = (name: string | undefined, property: string): string | undefined => {
    const style = styles.get(name);
    if (!style) return undefined;
    return attr(style.children.find(node => node.name === "style:paragraph-properties"), property)
      ?? resolve(attr(style, "style:parent-style-name"), property);
  };
  return {parts, paragraphs: nodes.filter(node => node.name === "text:p" || node.name === "text:h"),
    property: (paragraph: XmlElement, name: string) => resolve(attr(paragraph, "text:style-name"), name)};
}
const text = "Alpha " + Array.from({length: 60}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;margin-top:0pt;margin-bottom:0pt;";

for (const route of ["command", "async", "file"] as const)
for (const sample of samples.filter(sample => route === "command" || sample.name === "minimum32" || sample.name === "percent200"))
test(`HTML ODT retains recorded paragraph line height: ${sample.name} (${route})`, async () => {
  const input = encode('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${style}line-height:14pt">Before</p><p style="${style}line-height:${sample.height}">${text}</p>` +
    `<p style="${style}line-height:14pt">After</p></body></html>`);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const original = input.slice(), files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.html"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    const output = route === "async" ? files.get("/output/input.odt")! : await readFuseFile(fs, "/output/input.odt");
    const {paragraphs, property} = inspect(output);
    assert.deepEqual(paragraphs.map(p => {
      const minimum = property(p, "style:line-height-at-least");
      return minimum === undefined ? undefined : odtLength(minimum);
    }), [14, sample.rule === "atLeast" ? sample.advance : undefined, 14]);
    assert.deepEqual(paragraphs.map(p => property(p, "fo:line-height") ?? "normal"),
      ["normal", sample.odtLineHeight ?? "normal", "normal"]);
    const paragraphText = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "text:c") ?? 1))
      : node.content.map(part => part.kind === "element" ? paragraphText(part) : part.kind === "text" ? part.text : "").join("");
    assert.deepEqual(paragraphs.map(paragraphText), ["Before", text, "After"]);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    if (route !== "command" || sample.rule !== "atLeast") return;
    const reread = new Map([["/input.odt", output]]);
    const rendered = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], reread);
    assert.equal(rendered.exitCode, 0, rendered.stderr);
    const glyphs = PdfDocument.load(reread.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.ok(lines.length > 3, "target wraps naturally");
    assert.deepEqual([lines[0], lines.at(-1)].map(line => line!.map(g => g.unicode).join("")), ["Before", "After"]);
    assert.equal(lines.slice(1, -1).map(line => line.map(g => g.unicode).join("").trimEnd()).join(" "), text);
    const target = lines.slice(1, -1).map(line => line[0]!.baselineY);
    for (let i = 1; i < target.length; i++) assert.ok(Math.abs(target[i - 1]! - target[i]! - sample.advance) < 0.02);
  } finally {await fs.destroy();}
});

test("HTML ODT minimum line height keeps inherited styles, indentation, alignment and other package parts", async () => {
  const outputs = [];
  for (const height of ["14pt", "32pt"]) {
    const files = new Map([["/input.html", encode(`<div style="line-height:${height}"><h2 lang="fr-FR" style="text-align:center;margin-left:24pt;text-indent:12pt">` +
      '<b>Bold</b> <i>italic</i></h2><p style="line-height:24pt">Override</p><p>Inherited</p>' +
      '<p style="line-height:150%">Proportional</p></div><p>After</p>')]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = inspect(files.get("/input.odt")!);
    assert.deepEqual(output.paragraphs.map(p => output.property(p, "style:line-height-at-least")), [height, "24pt", height, undefined, undefined]);
    for (const [name, value] of [["fo:margin-left", "24pt"], ["fo:text-indent", "12pt"], ["fo:text-align", "center"]]) {
      assert.equal(output.property(output.paragraphs[0]!, name!), value);
    }
    outputs.push(output.parts);
  }
  const changed = decode(outputs[1]!.get("content.xml"));
  outputs[1]!.set("content.xml", encode(changed.replaceAll('style:line-height-at-least="32pt"', 'style:line-height-at-least="14pt"')));
  assert.deepEqual(outputs[1], outputs[0]);
});

test("HTML ODT proportional spacing preserves inheritance, overrides and sibling properties", async () => {
  const outputs = [];
  for (const height of ["150%", "200%"]) {
    const files = new Map([["/input.html", encode(`<div style="line-height:${height}"><h2 lang="fr-FR" style="text-align:center;margin-left:24pt;text-indent:12pt">` +
      '<b>Bold</b> <i>italic</i></h2><p style="line-height:24pt">Minimum</p><p>Inherited</p>' +
      '<p style="line-height:1">Override</p></div><p>After</p>')]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = inspect(files.get("/input.odt")!);
    assert.deepEqual(output.paragraphs.map(p => output.property(p, "fo:line-height") ?? "normal"), [height, "normal", height, "100%", "115%"]);
    assert.deepEqual(output.paragraphs.map(p => output.property(p, "style:line-height-at-least")), [undefined, "24pt", undefined, undefined, undefined]);
    for (const [name, value] of [["fo:margin-left", "24pt"], ["fo:text-indent", "12pt"], ["fo:text-align", "center"]]) {
      assert.equal(output.property(output.paragraphs[0]!, name!), value);
    }
    outputs.push(output.parts);
  }
  const changed = decode(outputs[1]!.get("content.xml"));
  outputs[1]!.set("content.xml", encode(changed.replaceAll('fo:line-height="200%"', 'fo:line-height="150%"')));
  assert.deepEqual(outputs[1], outputs[0], "only proportional line height changes");
});
