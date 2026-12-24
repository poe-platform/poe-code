import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import {odtLength} from "./odt-length.js";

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
const text = "Alpha " + Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;margin-left:0pt;margin-right:0pt;";

test("HTML ODT preserves recorded spacing after paragraphs and reread baseline deltas", async () => {
  // Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
  // b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts:
  // 24/48pt serialize as 0.3335/0.6665in and move After by 24/48pt
  // without moving target lines. A later 0pt resets the gap; combined
  // margins retain before=24pt and after=0.5in independently.
  const fs = createMemoryFuseFileSystem();
  let baseline: number[] | undefined, baselineLines: string[] | undefined;
  try {
    for (const [margin, after, before] of [
      ["", 0, 0], ["margin-bottom:24pt;", 24, 0], ["margin-bottom:48pt;", 48, 0],
      ["margin-bottom:24pt;margin-bottom:0pt;", 0, 0],
      ["margin-top:24pt;margin-bottom:36pt;margin-right:72pt;", 36, 24]
    ] as const) {
      const input = encode('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
        `<p style="${style}">Before</p><p style="${style}${margin}">${text}</p>` +
        `<p style="${style}">After</p></body></html>`);
      await writeFuseFile(fs, "/input.html", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      const output = await readFuseFile(fs, "/output/input.odt");
      const {paragraphs, property} = inspect(output);
      assert.deepEqual(paragraphs.map(p => property(p, "fo:margin-bottom")), ["0pt", `${after}pt`, "0pt"], margin);
      assert.deepEqual(paragraphs.map(p => property(p, "fo:margin-top")), ["0pt", `${before}pt`, "0pt"], margin);
      assert.deepEqual(paragraphs.map(p => odtLength(property(p, "style:line-height-at-least"))), [14, 14, 14]);
      const files = new Map([["/input.odt", output]]);
      const reread = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
      assert.equal(reread.exitCode, 0, reread.stderr);
      const pdf = PdfDocument.load(files.get("/input.pdf")!);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
      assert.ok(lines.length > 3, "target wraps naturally without empty paragraphs");
      assert.deepEqual([lines[0], lines.at(-1)].map(line => line!.map(g => g.unicode).join("")), ["Before", "After"]);
      assert.equal(lines.slice(1, -1).map(line => line.map(g => g.unicode).join("").trimEnd()).join(" "), text);
      const positions = lines.map(line => lines[0]![0]!.baselineY - line[0]!.baselineY);
      baseline ??= positions;
      const lineText = lines.map(line => line.map(g => g.unicode).join(""));
      baselineLines ??= lineText;
      assert.ok(Math.abs(positions[1]! - baseline[1]! - before) < 0.02, margin);
      assert.ok(Math.abs(positions.at(-1)! - positions.at(-2)! - (baseline.at(-1)! - baseline.at(-2)!) - after) < 0.02, margin);
      if (!before) {
        assert.deepEqual(lineText, baselineLines);
        assert.deepEqual(positions.slice(0, -1), baseline.slice(0, -1), "spacing after must not move target lines");
      }
    }
  } finally {await fs.destroy();}
});

test("HTML ODT spacing after preserves sibling properties, headings, run formatting and explicit resets", async () => {
  const outputs = [];
  for (const after of [0, 24]) {
    const files = new Map([["/input.html", encode(`<h2 lang="fr-FR" style="margin-bottom:${after}pt;margin-top:12pt;line-height:14pt;text-align:center;margin-left:24pt;text-indent:12pt">` +
      '<b>Bold</b> <i>italic</i></h2><p style="margin-bottom:48pt">Spaced</p>' +
      '<p style="margin-bottom:48pt;margin-bottom:0pt">Reset</p><p style="margin-bottom:24pt">Spaced again</p>')]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = inspect(files.get("/input.odt")!);
    assert.deepEqual(output.paragraphs.map(p => output.property(p, "fo:margin-bottom")), [`${after}pt`, "48pt", "0pt", "24pt"]);
    assert.equal(output.paragraphs[0]!.name, "text:h");
    for (const [name, value] of [["fo:margin-top", "12pt"], ["fo:margin-left", "24pt"], ["fo:text-indent", "12pt"], ["fo:text-align", "center"], ["style:line-height-at-least", "14pt"]]) {
      assert.equal(output.property(output.paragraphs[0]!, name!), value);
    }
    outputs.push(output.parts);
  }
  const changed = decode(outputs[1]!.get("content.xml"));
  outputs[1]!.set("content.xml", encode(changed.replace('fo:margin-bottom="24pt"', 'fo:margin-bottom="0pt"')));
  assert.deepEqual(outputs[1], outputs[0], "only the first paragraph's spacing changes");
});
