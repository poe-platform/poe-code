import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/html-docx-line-height.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0 with pinned fonts.
// Absolute lengths are minimum heights in twips; proportional heights use
// 240ths of a line. In particular, 24pt and 200% share 480 but not the rule.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const text = "Alpha " + Array.from({length: 60}, (_, i) => `W${String(i + 1).padStart(2, "0")}`).join(" ");
const style = "font-family:Courier New;font-size:12pt;margin-top:0pt;margin-bottom:0pt;";

for (const route of ["command", "sync", "async", "file"] as const)
for (const sample of route === "command" ? samples : samples.filter(sample => sample.name === "minimum32"))
test(`HTML DOCX retains recorded paragraph line height: ${sample.name} (${route})`, async () => {
  const input = encode('<!DOCTYPE html><html><head><meta charset="utf-8"></head><body>' +
    `<p style="${style}line-height:14pt">Before</p><p style="${style}line-height:${sample.height}">${text}</p>` +
    `<p style="${style}line-height:14pt">After</p></body></html>`);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  const original = input.slice(), files = new Map([["/input.html", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.html"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    const output = route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
    const paragraphs = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))].filter(n => n.name === "w:p");
    assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("")), ["Before", text, "After"]);
    assert.deepEqual(paragraphs.map(p => {
      const spacing = p.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:spacing");
      return [attr(spacing, "w:line"), attr(spacing, "w:lineRule")];
    }), [["280", "atLeast"], [sample.line, sample.rule], ["280", "atLeast"]]);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
    if (route !== "command" || sample.rule !== "atLeast") return;
    const reread = new Map([["/input.docx", output]]);
    assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], reread).exitCode, 0);
    const pdf = PdfDocument.load(reread.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
    assert.ok(lines.length > 3, "target wraps naturally");
    assert.deepEqual([lines[0], lines.at(-1)].map(line => line!.map(g => g.unicode).join("")), ["Before", "After"]);
    assert.equal(lines.slice(1, -1).map(line => line.map(g => g.unicode).join("").trimEnd()).join(" "), text);
    const target = lines.slice(1, -1).map(line => line[0]!.baselineY);
    for (let i = 1; i < target.length; i++) assert.ok(Math.abs(target[i - 1]! - target[i]! - sample.advance) < 0.02);
  } finally {await fs.destroy();}
});

test("HTML DOCX line height preserves sibling paragraph properties and run formatting", () => {
  const outputs = ["14pt", "32pt"].map(height => {
    const files = new Map([["/input.html", encode(`<h2 style="line-height:${height};text-align:center;margin-left:24pt;text-indent:12pt">` +
      '<b>Bold</b> <i>italic</i></h2><p style="line-height:14pt">After</p>')]]);
    assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
    return readZipArchiveEntries(files.get("/input.docx")!);
  });
  const changed = decode(outputs[1]!.get("word/document.xml"));
  for (const property of ['w:line="640" w:lineRule="atLeast"', '<w:pStyle w:val="Heading2"/>', '<w:jc w:val="center"/>', 'w:left="480"', 'w:firstLine="240"']) assert.ok(changed.includes(property), property);
  outputs[1]!.set("word/document.xml", encode(changed.replace('w:line="640"', 'w:line="280"')));
  assert.deepEqual(outputs[1], outputs[0]);
});

test("HTML DOCX minimum line height grows for taller text after rereading", () => {
  const files = new Map([["/input.html", encode('<p style="line-height:24pt;font-size:36pt">Large<br>text<br>control</p>')]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 0);
  const baselines = [...new Set(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.map(g => g.baselineY))];
  assert.equal(baselines.length, 3);
  for (let i = 1; i < baselines.length; i++) assert.ok(baselines[i - 1]! - baselines[i]! > 24, "minimum height must not clip large text");
});
