import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-endnote-table/reference.json" with {type: "json"};

const source = new Uint8Array(await readFile(new URL("./fixtures/docx-odt-endnote-table/endnote.docx", import.meta.url)));
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
const text = (node: XmlElement): string => node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1)) : node.content.map(child => child.kind === "element" ? text(child) : child.kind === "comment" ? "" : child.text).join("");
const points = (length: string) => Number(length.slice(0, -2)) * (length.endsWith("in") ? 72 : 1);

for (const route of ["command", "file", "async"] as const) it(`retains the recorded endnote table through ${route}`, async () => {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", source]]);
  const args = ["--headless", "--convert-to", "odt", "/input.docx"];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(route === "async" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), source);
    const output = route === "async" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt");
    if (route !== "command") {assert.ok(readZipArchiveEntries(output).has("content.xml")); return;}
    const reread = new Map([["/note.odt", output]]);
    const pdf = await runSofficeCli(["--convert-to", "pdf", "/note.odt"], reread);
    assert.equal(pdf.exitCode, 0, pdf.stderr);
    const document = PdfDocument.load(reread.get("/note.pdf")!);
    const rereadText = Array.from({length: document.pageCount}, (_, i) => document.getPage(i).evaluateDisplayList().glyphs.map(glyph => glyph.unicode).join("")).join("");
    for (const label of ["Note before", ...reference.rows.flat(), "Note after"]) assert.ok(rereadText.includes(label), label);
    const parts = readZipArchiveEntries(output), root = parseXml(decode(parts.get("content.xml")));
    const nodes = [...elements(root)], note = nodes.find(n => n.localName === "note")!;
    assert.equal(attr(note, "note-class"), reference.noteClass);
    assert.equal(text(note.children.find(n => n.localName === "note-citation")!), reference.citation);
    const body = note.children.find(n => n.localName === "note-body")!;
    assert.equal(body.children.length, 3);
    assert.ok(text(body.children[0]!).includes("Note before"));
    assert.ok(text(body.children[2]!).includes("Note after"));
    const frame = body.children[1]!.children.find(n => n.localName === "frame")!;
    assert.equal(attr(frame, "anchor-type"), "as-char");
    assert.equal(points(attr(frame, "width")!), reference.width);
    const table = frame.children.find(n => n.localName === "text-box")!.children.find(n => n.localName === "table")!;
    assert.equal(nodes.filter(n => n.localName === "table").length, 1);
    const styles = nodes.filter(n => n.localName === "style");
    const properties = (node: XmlElement, kind: string) => styles.find(n => attr(n, "name") === attr(node, "style-name"))!.children.find(n => n.localName === kind)!;
    assert.equal(points(attr(properties(table, "table-properties"), "width")!), reference.width);
    assert.deepEqual(table.children.filter(n => n.localName === "table-column").map(n => points(attr(properties(n, "table-column-properties"), "column-width")!)), reference.columns);
    const rows = table.children.filter(n => n.localName === "table-row").map(n => n.children.filter(n => n.localName === "table-cell"));
    assert.deepEqual(rows.map(row => row.map(text)), reference.rows);
    for (const cell of rows.flat()) {
      const props = properties(cell, "table-cell-properties");
      for (const side of ["top", "right", "bottom", "left"]) assert.equal(attr(props, `border-${side}`) ?? attr(props, "border"), reference.border);
      for (const span of [...elements(cell)].filter(n => n.localName === "span")) {
        const props = properties(span, "text-properties");
        assert.equal(attr(props, "font-size"), reference.size);
        assert.equal(attr(props, "font-family"), reference.family);
      }
    }
  } finally {await fs.destroy();}
});

for (const failure of ["output-limit", "cancellation"] as const) it(`keeps source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = new TextEncoder().encode("previous output");
  try {
    await writeFuseFile(fs, "/input.docx", source); await writeFuseFile(fs, "/input.odt", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (failure === "cancellation") controller.abort();}},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output-limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});

it("rejects unsupported merged note cells without replacing the destination", async () => {
  const parts = readZipArchiveEntries(source);
  parts.set("word/endnotes.xml", new TextEncoder().encode(decode(parts.get("word/endnotes.xml")).replace("<w:tcPr>", '<w:tcPr><w:gridSpan w:val="2"/>')));
  const input = createStoredZipArchive(Object.fromEntries(parts)), previous = new TextEncoder().encode("previous ODT");
  const files = new Map([["/input.docx", input], ["/input.odt", previous]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("table cell property: gridSpan"), result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(files.get("/input.odt"), previous);
  assert.deepEqual([...files.keys()], ["/input.docx", "/input.odt"]);
});

it("keeps distinct endnote tables bound to their own numbered references", async () => {
  const parts = readZipArchiveEntries(source), encode = (value: string) => new TextEncoder().encode(value);
  const notes = decode(parts.get("word/endnotes.xml"));
  const first = notes.slice(notes.indexOf('<w:endnote w:id="1">'), notes.lastIndexOf("</w:endnotes>"));
  parts.set("word/endnotes.xml", encode(notes.replace("</w:endnotes>", first.replace('w:id="1"', 'w:id="2"').replaceAll("A1", "C1").replaceAll("B1", "D1").replaceAll("A2", "C2").replaceAll("B2", "D2") + "</w:endnotes>")));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace('<w:endnoteReference w:id="1"/>', '<w:endnoteReference w:id="1"/><w:endnoteReference w:id="2"/>')));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const root = parseXml(decode(readZipArchiveEntries(files.get("/input.odt")!).get("content.xml")));
  const output = [...elements(root)].filter(n => n.localName === "note");
  assert.deepEqual(output.map(n => text(n.children.find(n => n.localName === "note-citation")!)), ["1", "2"]);
  assert.deepEqual(output.map(n => [...elements(n)].filter(n => n.localName === "table-cell").map(text)), [["A1", "B1", "A2", "B2"], ["C1", "D1", "C2", "D2"]]);
  assert.notEqual(attr(output[0]!, "id"), attr(output[1]!, "id"));
  assert.deepEqual(files.get("/input.docx"), input);
});
