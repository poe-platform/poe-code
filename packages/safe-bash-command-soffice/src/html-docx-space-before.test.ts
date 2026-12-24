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

test("HTML DOCX preserves recorded spacing before paragraphs and reread baseline deltas", async () => {
  // Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
  // b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts:
  // 24/48pt serialize as 480/960 twips and shift the target by 24/48pt;
  // a later 0pt resets the gap, including when other margins are present.
  const fs = createMemoryFuseFileSystem();
  let baseline: number[] | undefined;
  try {
    for (const [margin, before] of [
      ["margin-top:0pt", 0], ["margin-top:24pt", 24], ["margin-top:48pt", 48],
      ["margin-top:24pt;margin-top:0pt", 0],
      ["margin-top:24pt;margin-bottom:36pt;margin-right:72pt", 24]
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
        const spacing = p.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:spacing");
        return ["w:before", "w:line", "w:lineRule"].map(name => spacing?.attributes.find(a => a.name === name)?.value);
      }), [["0", "280", "atLeast"], [String(before * 20), "280", "atLeast"], ["0", "280", "atLeast"]], margin);
      const files = new Map([["/input.docx", output]]);
      const reread = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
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
      assert.ok(Math.abs(positions[1]! - baseline[1]! - before) < 0.02, margin);
      if (!margin.includes("margin-bottom")) {
        assert.equal(positions.length, baseline.length);
        positions.slice(1).forEach((position, i) => assert.ok(Math.abs(position - baseline![i + 1]! - before) < 0.02, margin));
      }
    }
  } finally {await fs.destroy();}
});

test("HTML DOCX spacing before preserves sibling properties and run formatting", () => {
  const outputs = [0, 24].map(before => {
    const files = new Map([["/input.html", encode(`<h2 style="margin-top:${before}pt;line-height:14pt;text-align:center;margin-left:24pt;text-indent:12pt">` +
      '<b>Bold</b> <i>italic</i></h2><p style="margin-top:0pt">After</p>')]]);
    const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    return readZipArchiveEntries(files.get("/input.docx")!);
  });
  const changed = decode(outputs[1]!.get("word/document.xml"));
  for (const property of ['w:before="480"', 'w:line="280" w:lineRule="atLeast"', '<w:pStyle w:val="Heading2"/>', '<w:jc w:val="center"/>', 'w:left="480"', 'w:firstLine="240"']) assert.ok(changed.includes(property), property);
  outputs[1]!.set("word/document.xml", encode(changed.replace('w:before="480"', 'w:before="0"')));
  assert.deepEqual(outputs[1], outputs[0]);
});
