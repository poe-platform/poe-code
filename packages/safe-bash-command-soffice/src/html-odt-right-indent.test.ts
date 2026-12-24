import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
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

test("HTML ODT preserves recorded right indentation and narrows reread wrapping without moving the left origin", async () => {
  // Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
  // b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts:
  // right24/right72 serialize as approximately 0.3335/1in; reset returns to 0.
  // Combined retains right=1in, before=0.3335in and after=0.5in.
  // Compare geometry relative to our baseline, independent of page/font defaults.
  const fs = createMemoryFuseFileSystem();
  let baseline: {text: string; x: number; y: number}[] | undefined;
  let baselineWidth = 0;
  try {
    for (const [margin, right, before, after] of [
      ["", 0, 0, 0], ["margin-right:24pt", 24, 0, 0], ["margin-right:72pt", 72, 0, 0],
      ["margin-right:72pt;margin-right:0pt", 0, 0, 0],
      ["margin-top:24pt;margin-bottom:36pt;margin-right:72pt", 72, 24, 36]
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
      assert.deepEqual(paragraphs.map(p => property(p, "fo:margin-right")), ["0pt", `${right}pt`, "0pt"], margin);
      for (const [name, value] of [["fo:margin-top", `${before}pt`], ["fo:margin-bottom", `${after}pt`],
        ["style:line-height-at-least", "14pt"], ["fo:margin-left", "0pt"], ["fo:text-indent", "0pt"]]) {
        assert.equal(property(paragraphs[1]!, name!), value);
      }
      const files = new Map([["/input.odt", output]]);
      const reread = await runSofficeCli(["--convert-to", "pdf", "/input.odt"], files);
      assert.equal(reread.exitCode, 0, reread.stderr);
      const pdf = PdfDocument.load(files.get("/input.pdf")!);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
      const geometry = lines.map(line => ({text: line.map(g => g.unicode).join(""), x: line[0]!.matrix[4], y: line[0]!.baselineY}));
      baseline ??= geometry;
      assert.ok(lines.length > 3, "target wraps naturally");
      assert.deepEqual([geometry[0]!.text, geometry.slice(1, -1).map(line => line.text.trimEnd()).join(" "), geometry.at(-1)!.text], ["Before", text, "After"]);
      for (const line of geometry) assert.equal(line.x, baseline[0]!.x, "right indentation preserves the left origin");
      const width = Math.max(...lines.slice(1, -1).map(line => line.at(-1)!.matrix[4] - line[0]!.matrix[4]));
      if (!right) {
        baselineWidth = width;
        assert.deepEqual(geometry, baseline, "explicit zero resets wrapping and positions to baseline");
      } else {
        assert.ok(width < baselineWidth, "right indentation narrows the target paragraph");
        assert.notDeepEqual(geometry.slice(1, -1).map(line => line.text), baseline.slice(1, -1).map(line => line.text));
      }
      assert.ok(Math.abs(baseline[1]!.y - geometry[1]!.y - before) < 0.02);
      assert.ok(Math.abs(geometry.at(-2)!.y - geometry.at(-1)!.y - (baseline.at(-2)!.y - baseline.at(-1)!.y) - after) < 0.02);
    }
  } finally {await fs.destroy();}
});

test("HTML ODT right indentation preserves sibling properties, headings, runs and explicit resets", async () => {
  for (const first of [12, -18]) {
    const outputs = [];
    for (const right of [0, 72]) {
      const files = new Map([["/input.html", encode(`<h2 lang="fr-FR" style="margin-right:${right}pt;margin-left:24pt;text-indent:${first}pt;` +
        'margin-top:12pt;margin-bottom:24pt;line-height:14pt;text-align:center"><b>Bold</b> <i>italic</i></h2>' +
        '<p style="margin-right:24pt">Indented</p><p style="margin-right:72pt;margin-right:0pt">Reset</p>' +
        '<p style="margin-right:72pt">Indented again</p><p>After</p>')]]);
      const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      const output = inspect(files.get("/input.odt")!);
      assert.deepEqual(output.paragraphs.map(p => output.property(p, "fo:margin-right")), [`${right}pt`, "24pt", "0pt", "72pt", undefined]);
      assert.equal(output.paragraphs[0]!.name, "text:h");
      for (const [name, value] of [["fo:margin-left", "24pt"], ["fo:text-indent", `${first}pt`], ["fo:margin-top", "12pt"],
        ["fo:margin-bottom", "24pt"], ["fo:text-align", "center"], ["style:line-height-at-least", "14pt"]]) {
        assert.equal(output.property(output.paragraphs[0]!, name!), value);
      }
      outputs.push(output.parts);
    }
    const changed = decode(outputs[1]!.get("content.xml"));
    outputs[1]!.set("content.xml", encode(changed.replace('fo:margin-right="72pt"', 'fo:margin-right="0pt"')));
    assert.deepEqual(outputs[1], outputs[0], "only the heading's right indentation changes");
  }
});

test("HTML ODT retains right indentation without other paragraph formatting", async () => {
  const files = new Map([["/input.html", encode('<p style="margin-right:24pt">Indented</p><p style="margin-right:0pt">Reset</p>')]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const {paragraphs, property} = inspect(files.get("/input.odt")!);
  assert.deepEqual(paragraphs.map(p => property(p, "fo:margin-right")), ["24pt", "0pt"]);
});
