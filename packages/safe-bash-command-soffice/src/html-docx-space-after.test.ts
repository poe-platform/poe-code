import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCliSync} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = "Alpha " + Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;margin-left:0pt;margin-right:0pt;";

test("HTML DOCX preserves recorded spacing after paragraphs and reread baseline deltas", async () => {
  // Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
  // b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts:
  // 24/48pt serialize as 480/960 twips and move After by 24/48pt without
  // moving target lines. A later 0pt resets the gap; combined margins retain
  // before=480, after=720 and line=280/atLeast on the same spacing element.
  const fs = createMemoryFuseFileSystem();
  let baseline: number[] | undefined, baselineLines: string[] | undefined;
  try {
    for (const [margin, after, before] of [
      ["margin-bottom:0pt", 0, 0], ["margin-bottom:24pt", 24, 0], ["margin-bottom:48pt", 48, 0],
      ["margin-bottom:24pt;margin-bottom:0pt", 0, 0],
      ["margin-top:24pt;margin-bottom:36pt;margin-right:72pt", 36, 24]
    ] as const) {
      const input = encode('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
        `<p style="${style}">Before</p><p style="${style}${margin}">${text}</p>` +
        `<p style="${style}">After</p></body></html>`);
      await writeFuseFile(fs, "/input.html", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      const output = await readFuseFile(fs, "/output/input.docx");
      const paragraphs = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))].filter(n => n.name === "w:p");
      assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("")), ["Before", text, "After"]);
      assert.deepEqual(paragraphs.map(p => {
        const spacing = p.children.find(n => n.name === "w:pPr")?.children.filter(n => n.name === "w:spacing");
        assert.equal(spacing?.length, 1, "paragraph and line spacing share one element");
        return ["w:before", "w:after", "w:line", "w:lineRule"].map(name => spacing![0]!.attributes.find(a => a.name === name)?.value);
      }), [["0", "0", "280", "atLeast"], [String(before * 20), String(after * 20), "280", "atLeast"], ["0", "0", "280", "atLeast"]], margin);
      const files = new Map([["/input.docx", output]]);
      const reread = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
      assert.equal(reread.exitCode, 0, reread.stderr);
      const pdf = PdfDocument.load(files.get("/input.pdf")!);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
      const lineText = lines.map(line => line.map(g => g.unicode).join(""));
      assert.ok(lines.length > 3, "target wraps naturally without empty paragraphs");
      assert.deepEqual([lineText[0], lineText.at(-1)], ["Before", "After"]);
      assert.equal(lineText.slice(1, -1).map(line => line.trimEnd()).join(" "), text);
      const positions = lines.map(line => lines[0]![0]!.baselineY - line[0]!.baselineY);
      baseline ??= positions;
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

test("HTML DOCX spacing after preserves sibling properties and run formatting", () => {
  const outputs = [0, 24].map(after => {
    const files = new Map([["/input.html", encode(`<h2 style="margin-bottom:${after}pt;margin-top:12pt;line-height:14pt;text-align:center;margin-left:24pt;text-indent:12pt">` +
      '<b>Bold</b> <i>italic</i></h2><p style="margin-bottom:0pt">After</p>')]]);
    const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    return readZipArchiveEntries(files.get("/input.docx")!);
  });
  const changed = decode(outputs[1]!.get("word/document.xml"));
  for (const property of ['w:after="480"', 'w:before="240"', 'w:line="280" w:lineRule="atLeast"', '<w:pStyle w:val="Heading2"/>', '<w:jc w:val="center"/>', 'w:left="480"', 'w:firstLine="240"']) assert.ok(changed.includes(property), property);
  outputs[1]!.set("word/document.xml", encode(changed.replace('w:after="480"', 'w:after="0"')));
  assert.deepEqual(outputs[1], outputs[0]);
});
