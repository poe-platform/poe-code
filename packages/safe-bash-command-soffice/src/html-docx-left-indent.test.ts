import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import samples from "./fixtures/html-docx-left-indent.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Left indentation is independent
// of the first-line/hanging property: 24pt is w:left="480" in all four cases.
// Positive first lines use w:firstLine; negative offsets use w:hanging.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of route === "sync" ? samples : samples.filter(sample => ["left24-indent12", "left24-indent-18"].includes(sample.name)))
test(`HTML DOCX retains recorded left and first-line indentation: ${sample.name} (${route})`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.html"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSha256);
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    const output = route === "sync" || route === "async" ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
    const paragraphs = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml"))))].filter(node => node.name === "w:p");
    assert.deepEqual(paragraphs.map(paragraph => [...elements(paragraph)].filter(node => node.name === "w:t").map(node => node.text).join("")), sample.texts);
    assert.deepEqual(paragraphs.map(paragraph => Number(paragraph.children.find(node => node.name === "w:pPr")?.children
      .find(node => node.name === "w:ind")?.attributes.find(attribute => attribute.name === "w:left")?.value ?? 0)), [0, sample.left, 0]);
    assert.deepEqual(paragraphs.map(paragraph => {
      const attributes = paragraph.children.find(node => node.name === "w:pPr")?.children.find(node => node.name === "w:ind")?.attributes;
      const first = attributes?.find(attribute => attribute.name === "w:firstLine")?.value;
      const hanging = attributes?.find(attribute => attribute.name === "w:hanging")?.value;
      assert.ok(first === undefined || hanging === undefined, "first-line and hanging attributes are mutually exclusive");
      assert.ok(Number(first ?? 0) >= 0 && Number(hanging ?? 0) >= 0, "DOCX stores unsigned first-line distances");
      return Number(first ?? 0) - Number(hanging ?? 0);
    }), [0, sample.firstLine, 0]);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), original);
  } finally {await fs.destroy();}
});

test("HTML DOCX left indentation changes only its paragraph property", () => {
  for (const first of [0, 12, 18, -18]) {
    const outputs = [0, 24].map(left => {
      const files = new Map([["/input.html", encode(samples.find(sample => sample.name === `left${left}-indent${first}`)!.html)]]);
      assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
      return readZipArchiveEntries(files.get("/input.docx")!);
    });
    const [plain, indented] = outputs;
    const xml = decode(indented!.get("word/document.xml"));
    assert.ok(xml.includes(' w:left="480"'));
    indented!.set("word/document.xml", encode(xml.replace(' w:left="480"', "").replace("<w:ind/>", "").replace("<w:pPr></w:pPr>", "")));
    assert.deepEqual(indented, plain, "text, first-line properties, styles and page geometry remain independent");
  }
});

test("HTML DOCX retains fractional left indents and resets them independently", () => {
  const files = new Map([["/input.html", encode('<p style="margin-left:28.35pt">Fractional</p>' +
    '<p style="margin-left:56.7pt">Nested</p>' +
    '<p style="margin-left:24pt;margin-left:0pt">Reset</p><p>After</p>')]]);
  assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
  const paragraphs = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml"))))].filter(node => node.name === "w:p");
  assert.deepEqual(paragraphs.map(paragraph => Number(paragraph.children.find(node => node.name === "w:pPr")?.children
    .find(node => node.name === "w:ind")?.attributes.find(attribute => attribute.name === "w:left")?.value ?? 0)), [567, 1134, 0, 0]);
});

test("HTML DOCX first-line indentation changes only its paragraph property", () => {
  for (const left of [0, 24]) {
    const outputs = [0, 12, 18, -18].map(first => {
      const files = new Map([["/input.html", encode(samples.find(sample => sample.name === `left${left}-indent${first}`)!.html)]]);
      assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
      const entries = readZipArchiveEntries(files.get("/input.docx")!);
      const xml = decode(entries.get("word/document.xml"));
      entries.set("word/document.xml", encode(xml.replace(` w:${first < 0 ? "hanging" : "firstLine"}="${Math.abs(first) * 20}"`, "")
        .replace("<w:ind/>", "").replace("<w:pPr></w:pPr>", "")));
      return entries;
    });
    for (const output of outputs.slice(1)) assert.deepEqual(output, outputs[0], "text, left indentation, styles and page geometry remain independent");
  }
});

test("HTML DOCX reread retains first-line offsets independently of paragraph left indentation", () => {
  for (const sample of samples) {
    const files = new Map([["/input.html", encode(sample.html)]]);
    assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
    assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 0);
    const pdf = PdfDocument.load(files.get("/input.pdf")!);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const lines = [...new Set(glyphs.map(glyph => glyph.baselineY))].map(y => glyphs.filter(glyph => glyph.baselineY === y));
    const texts = lines.map(line => line.map(glyph => glyph.unicode).join(""));
    assert.ok(lines.length > 3, "target wraps naturally");
    assert.deepEqual([texts[0], texts.slice(1, -1).map(text => text.trimEnd()).join(" "), texts.at(-1)], sample.texts);
    const baseline = lines[0]![0]!.matrix[4];
    for (const [index, line] of lines.slice(1, -1).entries()) {
      const expected = (sample.left + (index === 0 ? sample.firstLine : 0)) / 20;
      assert.ok(Math.abs(line[0]!.matrix[4] - baseline - expected) < 0.02, `${sample.name}: line ${index} starts at relative x ${expected}`);
    }
    assert.ok(Math.abs(lines.at(-1)![0]!.matrix[4] - baseline) < 0.02);
  }
});

test("HTML DOCX resets inherited first-line indentation with explicit zero", () => {
  for (const first of [12, -18]) {
    const files = new Map([["/input.html", encode(`<div style="margin-left:24pt;text-indent:${first}pt"><p>Inherited</p>` +
      '<p style="text-indent:0pt">Reset</p><p>Inherited again</p></div><p>After</p>')]]);
    assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.html"], files).exitCode, 0);
    const paragraphs = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/input.docx")!).get("word/document.xml"))))].filter(node => node.name === "w:p");
    assert.deepEqual(paragraphs.map(paragraph => {
      const attributes = paragraph.children.find(node => node.name === "w:pPr")?.children.find(node => node.name === "w:ind")?.attributes;
      const value = (name: string) => Number(attributes?.find(attribute => attribute.name === name)?.value ?? 0);
      return [value("w:left"), value("w:firstLine") - value("w:hanging")];
    }), [[480, first * 20], [480, 0], [480, first * 20], [0, 0]]);
  }
});
