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

test("HTML DOCX preserves recorded right indentation and narrows reread wrapping without moving the left origin", async () => {
  // Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
  // b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts:
  // right24/right72 serialize as 480/1440 twips; right-reset returns to 0.
  // Combined retains right=1440, before=480, after=720 and line=280/atLeast.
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
        ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
      const output = await readFuseFile(fs, "/output/input.docx");
      const paragraphs = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))].filter(n => n.name === "w:p");
      assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("")), ["Before", text, "After"]);
      assert.deepEqual(paragraphs.map(p => {
        const indent = p.children.find(n => n.name === "w:pPr")?.children.filter(n => n.name === "w:ind");
        assert.equal(indent?.length, 1);
        return indent![0]!.attributes.find(a => a.name === "w:right")?.value;
      }), ["0", String(right * 20), "0"], margin);
      const spacing = paragraphs[1]!.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:spacing");
      assert.deepEqual(["w:before", "w:after", "w:line", "w:lineRule"].map(name => spacing?.attributes.find(a => a.name === name)?.value),
        [String(before * 20), String(after * 20), "280", "atLeast"]);
      const files = new Map([["/input.docx", output]]);
      const reread = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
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

test("HTML DOCX right indentation shares one element with left and first-line or hanging indentation", () => {
  for (const first of [12, -18]) {
    const outputs = [0, 72].map(right => {
      const files = new Map([["/input.html", encode(`<h2 style="margin-right:${right}pt;margin-left:24pt;text-indent:${first}pt;` +
        'margin-top:12pt;margin-bottom:24pt;line-height:14pt;text-align:center"><b>Bold</b> <i>italic</i></h2><p>After</p>')]]);
      const result = runSofficeCliSync(["--convert-to", "docx", "/input.html"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      return readZipArchiveEntries(files.get("/input.docx")!);
    });
    const changed = decode(outputs[1]!.get("word/document.xml"));
    const indents = [...elements(parseXml(changed))].filter(n => n.name === "w:ind");
    assert.equal(indents.length, 1);
    assert.deepEqual(indents[0]!.attributes.map(a => [a.name, a.value]),
      [["w:left", "480"], [first < 0 ? "w:hanging" : "w:firstLine", String(Math.abs(first) * 20)], ["w:right", "1440"]]);
    outputs[1]!.set("word/document.xml", encode(changed.replace('w:right="1440"', 'w:right="0"')));
    assert.deepEqual(outputs[1], outputs[0], "right indentation preserves sibling paragraph properties, runs and package parts");
  }
});
