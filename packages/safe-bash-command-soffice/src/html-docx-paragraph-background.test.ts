import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-docx-paragraph-background-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = "Alpha " + Array.from({length: 40}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;line-height:14pt;margin-top:0pt;margin-bottom:0pt;";
function html(rule: string, span: string) {
  return '<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${style}">Before</p><p style="${style}${rule}">${span ? text.replace("W10", `<span style="background-color:${span}">W10</span>`) : text}</p>` +
    `<p style="${style}">After</p></body></html>`;
}
function fill(properties: XmlElement | undefined) {
  const shading = properties?.children.find(n => n.name === "w:shd");
  if (!shading) return null;
  assert.equal(shading.attributes.find(a => a.name === "w:val")?.value, "clear");
  const color = shading.attributes.find(a => a.name === "w:fill")?.value;
  return color === "auto" ? null : color?.toUpperCase();
}

// Original input hashes and resolved paragraph/run fills recorded with
// @matbee/libreoffice-converter 2.7.2 WASM and pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Paragraph and character shading
// are independently owned. Native DOCX can paint a paragraph rectangle twice;
// this checks its semantics, not whole-page pixel equality to direct HTML.
for (const sample of cases) test(`HTML DOCX retains recorded paragraph background: ${sample.name}`, async () => {
  const source = html(sample.rule, sample.span), input = encode(source), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  assert.deepEqual(parseHtmlBlocks(source, false).map(b => b.paragraphFill ?? null), [null, sample.paragraphFill?.toLowerCase() ?? null, null]);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    const output = await readFuseFile(fs, "/output/input.docx");
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))];
    const paragraphs = nodes.filter(n => n.name === "w:p");
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("")), ["Before", text, "After"]);
    assert.deepEqual(paragraphs.map(p => fill(p.children.find(n => n.name === "w:pPr"))), [null, sample.paragraphFill, null]);
    assert.ok(!nodes.some(n => n.name === "w:highlight"), "paragraph backgrounds are not text highlights");
    const characters = nodes.filter(n => n.name === "w:r").flatMap(run => {
      const color = fill(run.children.find(n => n.name === "w:rPr"));
      return run.children.filter(n => n.name === "w:t").flatMap(n => [...n.text].map(text => ({text, color})));
    });
    const word = ("Before" + text).indexOf("W10");
    assert.deepEqual(characters, [...("Before" + text + "After")].map((text, i) => ({text, color: i >= word && i < word + 3 ? sample.runFill : null})));

    // Removing only paragraph background preserves every other property and
    // glyph, including the independent inline background and inset margins.
    const control = html(sample.rule.split(";").filter(rule => !rule.startsWith("background-color:")).join(";"), sample.span);
    const files = new Map([["/control.html", encode(control)], ["/input.docx", output]]);
    const converted = runSofficeCliSync(["--convert-to", "docx", "/control.html"], files);
    assert.equal(converted.exitCode, 0, converted.stderr);
    const unshaded = readZipArchiveEntries(files.get("/control.docx")!), shaded = readZipArchiveEntries(output);
    const xml = decode(shaded.get("word/document.xml"));
    shaded.set("word/document.xml", encode(sample.paragraphFill ? xml.replace(`<w:shd w:val="clear" w:fill="${sample.paragraphFill.toLowerCase()}"/>`, "") : xml));
    assert.deepEqual(shaded, unshaded, "only paragraph shading changes in the DOCX package");
    const reread = runSofficeCliSync(["--convert-to", "pdf", "/input.docx", "/control.docx"], files);
    assert.equal(reread.exitCode, 0, reread.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!), baseline = PdfDocument.load(files.get("/control.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList(), before = baseline.getPage(0).evaluateDisplayList();
    assert.deepEqual(display.glyphs, before.glyphs);
    const lines = [...new Set(display.glyphs.map(g => g.baselineY))];
    assert.ok(lines.length > 3, "target wraps naturally");
    const backgrounds = display.paths.filter(p => p.segments[0]?.kind === "rect" && p.segments[0].width > 100);
    assert.equal(backgrounds.length, sample.paragraphFill ? lines.length - 2 : 0);
    const inset = sample.name === "paragraph-inset";
    for (const path of backgrounds) {
      const rect = path.segments[0]!;
      assert.equal(rect.kind, "rect");
      if (rect.kind !== "rect") continue;
      assert.equal(rect.x, 72 + (inset ? 24 : 0));
      assert.equal(rect.x + rect.width, 540 - (inset ? 48 : 0));
      const glyphs = display.glyphs.filter(g => g.baselineY >= rect.y && g.baselineY < rect.y + rect.height);
      assert.ok(glyphs.length > 0);
      assert.ok(!glyphs.map(g => g.unicode).join("").includes("Before"));
      assert.ok(!glyphs.map(g => g.unicode).join("").includes("After"));
      assert.ok(rect.x + rect.width > glyphs.at(-1)!.matrix[4] + 7.2, "fill extends beyond the last word");
      for (const [i, channel] of (["r", "g", "b"] as const).entries()) {
        assert.ok(Math.abs(path.fillColor![channel] - Number.parseInt(sample.paragraphFill!.slice(i * 2, i * 2 + 2), 16) / 255) < 0.00001);
      }
    }
    assert.deepEqual(display.paths.filter(p => !backgrounds.includes(p)), before.paths, "inline paint survives independently");
  } finally {await fs.destroy();}
});
