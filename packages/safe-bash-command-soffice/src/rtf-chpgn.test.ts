import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-chpgn.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
async function convert(source: string, route: "command" | "file" | "async" | "sync", format = "pdf") {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.rtf"];
  if (route === "async" || route === "sync") {
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get(`/output/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return await readFuseFile(fs, `/output/input.${format}`);
  } finally {await fs.destroy();}
}
const pages = (pdf: PdfDocument) => Array.from({length: pdf.pageCount}, (_, page) => pdf.getPage(page).extractText().split("\n").filter(Boolean).sort());
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;

// Compact source, PDF text and editable-field observations from recorded WASM exports.
// The literal and stale-cache explicit PAGE controls distinguish live fields from digits.
for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`evaluates recorded RTF ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(encode(sample.rtf)).digest("hex"), sample.inputSHA256);
  assert.deepEqual(pages(PdfDocument.load(await convert(sample.rtf, route))), sample.pages);
});

for (const format of ["docx", "odt"] as const)
for (const sample of recorded.cases)
it(`retains recorded editable ${sample.name} fields (${format})`, async () => {
  const parts = readZipArchiveEntries(await convert(sample.rtf, "command", format));
  const fields: string[] = [];
  for (const [part, bytes] of parts) {
    if (!part.endsWith(".xml")) continue;
    const root = parseXml(decode(bytes));
    const stories = format === "docx" ? [root] : [...elements(root)].filter(node => node.name === "office:text" || node.name === "style:header" || node.name === "style:footer");
    for (const story of stories) {
      const name = format === "docx" ? part === "word/document.xml" ? "body" : part.startsWith("word/header") ? "header" : "footer"
        : story.name === "office:text" ? "body" : story.localName;
      const found = [...elements(story)].filter(node => format === "docx" ? node.localName === "fldSimple" : node.name === "text:page-number");
      if (found.length) assert.equal(name, sample.story);
      for (const field of found) {
        if (format === "odt") assert.equal(attr(field, "select-page"), "current");
        fields.push(format === "docx" ? attr(field, "instr")!.trim() : "PAGE");
      }
    }
  }
  assert.deepEqual(fields, sample.fields);
  // Changing logical numbering after export must update the retained field on reread.
  if (format === "docx" && sample.variant === "symbol") {
    const xml = decode(parts.get("word/document.xml"));
    parts.set("word/document.xml", encode(xml.includes("<w:sectPr>") ? xml.replace("<w:sectPr>", '<w:sectPr><w:pgNumType w:start="5"/>')
      : xml.replace("</w:body>", '<w:sectPr><w:pgNumType w:start="5"/></w:sectPr></w:body>')));
    const files = new Map([["/edited.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
    const result = await runSofficeCli(["--convert-to", "pdf", "/edited.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(pages(PdfDocument.load(files.get("/edited.pdf")!)), sample.pages.map((page, index) => page.map(line => line.replace(`Number: ${index + 1}`, `Number: ${index + 5}`))));
  }
});

for (const route of ["command", "async"] as const) {
  it(`preserves CHPGN formatting, adjacent fields, hidden destinations and resets (${route})`, async () => {
    const source = String.raw`{\rtf1 Before {\b\fs36\chpgn}\chpgn 99{\*\unknown\chpgn}\par\plain\pard RESET \chpgn}`;
    const pdf = PdfDocument.load(await convert(source, route));
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Before 1199RESET 1");
    assert.equal(glyphs[7]!.fontName, "LiberationSerif-Bold");
    assert.equal(glyphs[7]!.fontSize, 18);
    assert.ok(glyphs.slice(8).every(g => g.fontName === "LiberationSerif" && g.fontSize === 12));
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(await convert(source, route, "docx")).get("word/document.xml"))))];
    const fields = nodes.filter(node => node.localName === "fldSimple");
    assert.equal(fields.length, 3);
    assert.ok([...elements(fields[0]!)].some(node => node.localName === "b"));
    assert.ok(fields.slice(1).every(field => ![...elements(field)].some(node => node.localName === "b")));
  });

  it(`keeps CHPGN independent of preceding field formats and section defaults (${route})`, async () => {
    const source = String.raw`{\rtf1{\field{\*\fldinst PAGE \\* ROMAN}{\fldrslt 99}} \chpgn\par\pgnucltr\chpgn\sect\sectd\chpgn}`;
    assert.deepEqual(pages(PdfDocument.load(await convert(source, route))), [["A", "I A"], ["2"]]);
  });

  it(`evaluates CHPGN after automatic pagination with an authored start (${route})`, async () => {
    const source = String.raw`{\rtf1\pgnstart5\margb12000 ${Array.from({length: 16}, () => String.raw`Number: \chpgn\par `).join("")}}`;
    const pdf = PdfDocument.load(await convert(source, route));
    assert.ok(pdf.pageCount > 1);
    for (const [index, page] of pages(pdf).entries()) assert.ok(page.every(line => line === `Number: ${index + 5}`));
  });
}

for (const route of ["file", "sync"] as const)
it(`exposes CHPGN through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "chpgn-body-symbol")!;
  assert.deepEqual(pages(PdfDocument.load(await convert(sample.rtf, route))), sample.pages);
  const parts = readZipArchiveEntries(await convert(sample.rtf, route, "docx"));
  const nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  assert.deepEqual(nodes.filter(node => node.localName === "fldSimple").map(node => attr(node, "instr")!.trim()), sample.fields);
});

for (const format of ["docx", "odt"] as const)
it(`retains styled CHPGN and explicit PAGE fields in editable repeating stories (${format})`, async () => {
  const source = String.raw`{\rtf1{\header H{\b\fs36\chpgn} page {\field{\*\fldinst PAGE}{\fldrslt 99}} end}{\footer F{\i\fs28\chpgn} end}First\page Second}`;
  const output = await convert(source, "async", format);
  const files = new Map([[`/reopen.${format}`, output]]);
  const result = await runSofficeCli(["--convert-to", "pdf", `/reopen.${format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/reopen.pdf")!);
  assert.deepEqual(pages(pdf), [["F1 end", "First", "H1 page 1 end"], ["F2 end", "H2 page 2 end", "Second"]]);
  if (format === "odt") {
    const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("styles.xml"))))];
    for (const [kind, size, property, value] of [["header", "18pt", "font-weight", "bold"], ["footer", "14pt", "font-style", "italic"]] as const) {
      const story = nodes.find(node => node.name === `style:${kind}`)!;
      const span = [...elements(story)].find(node => node.name === "text:span" && node.children.some(child => child.name === "text:page-number"))!;
      const style = nodes.find(node => node.name === "style:style" && attr(node, "name") === attr(span, "style-name"))!;
      const properties = style.children.find(node => node.name === "style:text-properties")!;
      assert.equal(attr(properties, "font-size"), size);
      assert.equal(attr(properties, property), value);
      assert.equal(attr(properties, "font-family"), "Times New Roman");
    }
    return;
  }
  for (let page = 0; page < pdf.pageCount; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    const header = glyphs[glyphs.findIndex(g => g.unicode === "H") + 1]!;
    const footer = glyphs.find((g, index) => g.unicode === String(page + 1) && glyphs[index - 1]?.unicode === "F")!;
    assert.ok(header.fontName.includes("Bold"), header.fontName);
    assert.equal(header.fontSize, 18);
    assert.ok(footer.fontName.includes("Italic"), footer.fontName);
    assert.equal(footer.fontSize, 14);
    assert.ok(glyphs.filter(g => g.unicode === "e").every(g => g.fontSize === 12));
  }
});

for (const format of ["docx", "odt"] as const)
it(`preserves unrelated cached story fields beside CHPGN (${format})`, async () => {
  const source = String.raw`{\rtf1{\header\chpgn {\field{\*\fldinst FORMCHECKBOX}{\fldrslt CHECK}}{\field{\*\fldinst UNKNOWN}{\fldrslt OTHER}}}Body}`;
  const parts = readZipArchiveEntries(await convert(source, "async", format));
  const nodes = [...elements(parseXml(decode(parts.get(format === "docx" ? "word/header1.xml" : "styles.xml"))))];
  assert.ok(nodes.some(node => node.text.includes("CHECK")));
  assert.ok(nodes.some(node => node.text.includes("OTHER")));
});

for (const failure of ["output limit", "cancellation"] as const)
it(`preserves CHPGN source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = encode(recorded.cases[1]!.rtf), previous = Uint8Array.of(1, 2, 3);
  const controller = new AbortController(), reason = new Error("cancel CHPGN conversion");
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stderr: {async write() {}},
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}
    }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});
