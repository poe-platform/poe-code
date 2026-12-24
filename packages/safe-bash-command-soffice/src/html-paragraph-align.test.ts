import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import recorded from "./fixtures/html-paragraph-align.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Valid p align overrides CSS,
// including !important; middle=center, char=left. Unknown/empty keep CSS.
// Valid text-align declarations apply in order, ignoring !important.
// Quoted left/center/right/justify match the unquoted controls; unknown strings are ignored.
// Class and p.class center match inline center; unmatched classes stay left and inline right wins.
// A matching ID aligns right; an unrelated ID and an inline left reset stay left.
// Plain p rules justify non-final lines; inline left overrides the tag rule.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = "Alpha " + Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;";

for (const sample of recorded.cases) {
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>${sample.sheet ?? ""}</style></head><body><p style="${style}text-align:left;">Before</p>` +
    `<p id="target" ${sample.attrs} style="${style}${sample.css}">${text}</p><p style="${style}text-align:left;">After</p></body></html>`;
  for (const format of ["pdf", "docx", "odt"] as const) test(`HTML paragraph alignment retains Writer precedence: ${sample.name} → ${format}`, async () => {
    const fs = createMemoryFuseFileSystem(), input = encode(html), original = input.slice();
    try {
      await writeFuseFile(fs, "/input.html", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", format, "--outdir", "/output", "/input.html"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
      const output = await readFuseFile(fs, `/output/input.${format}`);
      let pdfBytes = output;
      if (format !== "pdf") {
        const parts = readZipArchiveEntries(output);
        const content = parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")));
        let alignments: (string | undefined)[];
        if (format === "docx") {
          alignments = [...elements(content)].filter(n => n.name === "w:p").map(p => {
            const jc = p.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:jc");
            return jc ? attr(jc, "w:val") : "left";
          });
        } else {
          const styles = new Map([...elements(parseXml(decode(parts.get("styles.xml")))), ...elements(content)]
            .filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
          const resolve = (name: string | undefined): string => {
            const node = styles.get(name);
            if (!node) return "left";
            const properties = node.children.find(n => n.name === "style:paragraph-properties");
            return properties && attr(properties, "fo:text-align") || resolve(attr(node, "style:parent-style-name"));
          };
          alignments = [...elements(content)].filter(n => n.name === "text:p").map(p => resolve(attr(p, "text:style-name")));
        }
        assert.deepEqual(alignments.map(a => a === "start" ? "left" : a === "end" ? "right" : a === "both" ? "justify" : a),
          ["left", sample.alignment, "left"]);
        const files = new Map([[`/input.${format}`, output]]);
        const reread = await runSofficeCli(["--convert-to", "pdf", `/input.${format}`], files);
        assert.equal(reread.exitCode, 0, reread.stderr);
        pdfBytes = files.get("/input.pdf")!;
      }
      const pdf = PdfDocument.load(pdfBytes);
      assert.equal(pdf.pageCount, 1);
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
      assert.ok(lines.length > 3, "target wraps naturally");
      assert.deepEqual([lines[0], lines.at(-1)].map(line => line!.map(g => g.unicode).join("")), ["Before", "After"]);
      assert.equal(lines.slice(1, -1).map(line => line.map(g => g.unicode).join("").trimEnd()).join(" "), text);
      if (format === "pdf") {
        const reference = recorded.lines[sample.alignment as keyof typeof recorded.lines];
        assert.equal(lines.length, reference.length);
        for (const [index, line] of lines.entries()) {
          for (const [actual, expected] of [[line[0]!.matrix[4], reference[index]![0]!], [line.at(-1)!.matrix[4], reference[index]![1]!]]) {
            assert.ok(Math.abs(actual! - expected!) < 0.16, `line ${index}: ${actual} vs recorded ${expected}`);
          }
        }
      } else {
        const bounds = lines.slice(1, -1).map(line => {
          const visible = line.filter(g => g.unicode !== " ");
          return [visible[0]!.matrix[4], visible.at(-1)!.matrix[4] + visible.at(-1)!.advanceWidth];
        });
        const left = lines[0]![0]!.matrix[4];
        assert.ok(Math.abs(lines.at(-1)![0]!.matrix[4] - left) < 0.02);
        for (const [index, [start, end]] of bounds.entries()) {
          if (sample.alignment === "center") assert.ok(Math.abs((start! + end!) - (bounds[0]![0]! + bounds[0]![1]!)) < 0.2);
          else if (sample.alignment === "right") assert.ok(Math.abs(end! - bounds[0]![1]!) < 0.2);
          else assert.ok(Math.abs(start! - left) < 0.02);
          if (sample.alignment === "justify" && index < bounds.length - 1) assert.ok(Math.abs(end! - bounds[0]![1]!) < 0.2);
        }
        if (sample.alignment === "center" || sample.alignment === "right") assert.ok(bounds.at(-1)![0]! > left + 20, "short final line is aligned after reread");
        if (sample.alignment === "justify") assert.ok(bounds[0]![1]! > bounds.at(-1)![1]! + 20, "only non-final lines expand after reread");
      }
    } finally {await fs.destroy();}
  });
}

test("HTML p align stays local, inherits into text and leaves other attributes alone", () => {
  const blocks = parseHtmlBlocks('<div style="text-align:right"><p align="CENTER">Center <span align="right">span</span></p>' +
    '<p align="left">Left</p><p>Inherited</p></div><p>Default</p><div align="center">Div</div>');
  assert.deepEqual(blocks.map(b => [b.text, b.alignment]), [["Center span", "center"], ["Left", undefined], ["Inherited", "right"], ["Default", undefined], ["Div", undefined]]);
});

test("HTML quoted text-align uses CSS strings without coercing other properties", () => {
  const blocks = parseHtmlBlocks('<div style="text-align:right"><p style="text-align:&quot;CENTER&quot;">Double quoted</p>' +
    '<p style="text-align:\'c\\65 nter\'">Escaped</p>' +
    '<p style="text-align:center!important;text-align:\'left\'">Reset</p>' +
    '<p style="text-align:\'invalid\';text-align:\'center\' extra">Inherited</p></div>' +
    '<p style="color:red;color:\'blue\';font-weight:\'bold\';text-align:\'right\'">Right red</p>');
  assert.deepEqual(blocks.map(b => [b.text, b.alignment]), [
    ["Double quoted", "center"], ["Escaped", "center"], ["Reset", undefined], ["Inherited", "right"], ["Right red", "right"]
  ]);
  assert.equal(blocks.at(-1)?.styles?.[0]?.color, "ff0000");
  assert.ok(!blocks.at(-1)?.styles?.[0]?.bold);
});

test("HTML class alignment preserves declaration order, inline resets and unrelated styles", () => {
  const blocks = parseHtmlBlocks('<style>.box{color:red;text-align:right!important;text-align:\'CENTER\';text-align:invalid} ' +
    'p.box{text-align:center!important;text-align:left} .right{text-align:center!important;text-align:\'RIGHT\';text-align:center extra} ' +
    'p{ text-align:right } #target{text-align:right} div.box{text-align:right}</style>' +
    '<p class="box">Left red</p><p class="right" style="text-align:left;color:blue">Left blue</p>' +
    '<p class="right">Right</p><p class="right" style="text-align:invalid">Still right</p>' +
    '<p id="other">Default</p><p>After</p>');
  assert.deepEqual(blocks.map(b => [b.text, b.alignment]), [
    ["Left red", undefined], ["Left blue", undefined], ["Right", "right"], ["Still right", "right"], ["Default", "right"], ["After", "right"]
  ]);
  assert.equal(blocks[0]?.styles?.[0]?.color, "ff0000");
  assert.equal(blocks[1]?.styles?.[0]?.color, "0000ff");
});

test("HTML paragraph tag alignment keeps selector scope, declaration order and borders", () => {
  const blocks = parseHtmlBlocks('<style>p{border-bottom:1pt solid red;text-align:right!important;text-align:\'CENTER\';color:red} ' +
    'p{text-align:invalid;text-align:left extra} .box{text-align:left} #target{text-align:right}</style>' +
    '<p>Center <span>span</span></p><p class="box">Class left</p><p id="target" class="box">ID right</p>' +
    '<p style="text-align:left">Inline left</p><p align="right">Attribute right</p>' +
    '<h1>Heading</h1><div>Container</div><p style="text-align:invalid">Still center</p>');
  assert.deepEqual(blocks.map(b => [b.text, b.alignment]), [
    ["Center span", "center"], ["Class left", undefined], ["ID right", "right"], ["Inline left", undefined],
    ["Attribute right", "right"], ["Heading", undefined], ["Container", undefined], ["Still center", "center"]
  ]);
  assert.equal(blocks[0]?.bottomBorder?.color, "ff0000");
  assert.ok(blocks[0]?.styles?.every(s => s.color !== "ff0000"), "tag color support stays unchanged");
  assert.deepEqual(parseHtmlBlocks('<style>p{text-align:right} p{text-align:left}</style><p>Reset</p>').map(b => b.alignment), [undefined]);
});

test("HTML ID paragraph alignment stays local and preserves class and inline precedence", () => {
  const blocks = parseHtmlBlocks('<style>.box{color:red;text-align:center} #target{text-align:right} ' +
    '#reset{text-align:right!important;text-align:left} #quoted{text-align:\'RIGHT\';text-align:invalid} ' +
    '#inline{text-align:right} #heading{text-align:right} #container{text-align:right}</style>' +
    '<p id="target" class="box">Right red</p><p id="reset" class="box">Left red</p>' +
    '<p id="quoted">Quoted right</p><p id="inline" class="box" style="text-align:left;color:blue">Left blue</p>' +
    '<p class="box">Class center</p><p>Default</p><h1 id="heading" class="box">Heading center</h1>' +
    '<div id="container"><p>Nested default</p></div><p>After</p>');
  assert.deepEqual(blocks.map(b => [b.text, b.alignment]), [
    ["Right red", "right"], ["Left red", undefined], ["Quoted right", "right"], ["Left blue", undefined],
    ["Class center", "center"], ["Default", undefined], ["Heading center", "center"], ["Nested default", undefined], ["After", undefined]
  ]);
  assert.equal(blocks[0]?.styles?.[0]?.color, "ff0000");
  assert.equal(blocks[1]?.styles?.[0]?.color, "ff0000");
  assert.equal(blocks[3]?.styles?.[0]?.color, "0000ff");
});
