import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-footnote-table/${name}`, import.meta.url)));
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {return node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1)) : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}
function inspect(output: Uint8Array, bodyTable = false) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const body = nodes.find(node => node.localName === "text")!;
  const tables = nodes.filter(node => node.localName === "table");
  assert.equal(tables.length, 1);
  const table = tables[0]!;
  assert.equal(table.children.filter(node => node.localName === "table-column").length, 2);
  assert.deepEqual(table.children.filter(node => node.localName === "table-row").map(row => row.children.map(text)), [["A1", "B1"], ["A2", "B2"]]);
  const style = (node: XmlElement) => nodes.find(candidate => candidate.localName === "style" && attr(candidate, "name") === attr(node, "style-name"))!;
  const points = (value: string) => parseFloat(value) * (value.endsWith("in") ? 72 : 1);
  assert.equal(points(attr(style(table).children[0]!, "width")!), 144);
  for (const column of table.children.filter(node => node.localName === "table-column"))
    assert.ok(Math.abs(points(attr(style(column).children[0]!, "column-width")!) - 72) < 0.1);
  for (const cell of nodes.filter(node => node.localName === "table-cell")) {
    const properties = style(cell).children[0]!;
    for (const edge of ["top", "right", "bottom", "left"]) assert.equal(attr(properties, `border-${edge}`) ?? attr(properties, "border"), "0.5pt solid #000000");
    const span = [...elements(cell)].find(node => node.localName === "span")!;
    const font = style(span).children[0]!;
    assert.equal(attr(font, "font-size"), "10pt");
    assert.equal(attr(font, "font-family") ?? attr(font, "font-name"), "Arial");
  }
  if (bodyTable) {assert.ok(body.children.includes(table)); assert.equal(nodes.filter(node => node.localName === "note").length, 0); return;}
  const notes = nodes.filter(node => node.localName === "note");
  assert.equal(notes.length, 1);
  const note = notes[0]!;
  assert.equal(attr(note, "note-class"), "footnote");
  assert.equal(text(note.children[0]!), "1");
  const noteBody = note.children[1]!;
  assert.deepEqual(noteBody.children.map(text), [" Note before", "A1B1A2B2", " Note after"]);
  const frame = [...elements(noteBody.children[1]!)].find(node => node.localName === "frame")!;
  assert.equal(attr(frame, "anchor-type"), "as-char");
  assert.equal(points(attr(frame, "width")!), 144);
  assert.equal(frame.children[0]!.localName, "text-box");
  assert.equal(frame.children[0]!.children[0], table);
  assert.ok([...elements(body.children.find(node => node.localName === "p")!)].includes(note));
  assert.equal(text(body), "Body before 1 Note beforeA1B1A2B2 Note after Body after");
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM.
// DOCX fixtures omit unused package parts/styles; authored body/note XML is intact.
it("matches the recorded editable footnote table structure", () => inspect(fixture("reference.odt")));

for (const route of ["command", "async", "file"] as const) it(`retains an editable footnote table through ${route}`, async () => {
  const input = fixture("source.docx"), original = input.slice(), files = new Map([["/source.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
    const result = route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    inspect(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "publish", "cancel"] as const) it(`keeps footnote table output atomic (${mode})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = new TextEncoder().encode("previous");
  const input = fixture("source.docx"), handles = new Set<unknown>();
  let chunks = 0;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 16384); return fs.write!(...args);},
    async publish(parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) {
      if (mode === "publish") throw failure;
      return fs.publish!(parent, name, (async function* () {
        for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); if (mode === "cancel") controller.abort(failure); yield bytes;}
      })(), options);
    }
  };
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const operation = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    if (mode === "success") {assert.equal((await operation).exitCode, 0); assert.ok(chunks); inspect(await readFuseFile(fs, "/source.odt"));}
    else {await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);}
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("rejects unsupported merged note cells without flattening or publishing", async () => {
  const parts = readZipArchiveEntries(fixture("source.docx"));
  parts.set("word/footnotes.xml", new TextEncoder().encode(decode(parts.get("word/footnotes.xml")).replace("<w:tcPr>", '<w:tcPr><w:gridSpan w:val="2"/>')));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported DOCX footnote table cell property: gridSpan"));
  assert.equal(files.has("/source.odt"), false);
  assert.deepEqual(files.get("/source.docx"), input);
});

it("binds each table and its numbering to the correct footnote", async () => {
  const parts = readZipArchiveEntries(fixture("source.docx")), encode = (text: string) => new TextEncoder().encode(text);
  const source = decode(parts.get("word/footnotes.xml"));
  const first = source.slice(source.indexOf('<w:footnote w:id="1">'), source.lastIndexOf("</w:footnotes>"));
  parts.set("word/footnotes.xml", encode(source.replace("</w:footnotes>", first.replace('w:id="1"', 'w:id="2"').replaceAll("A1", "C1").replaceAll("B1", "D1").replaceAll("A2", "C2").replaceAll("B2", "D2") + "</w:footnotes>")));
  parts.set("word/document.xml", encode(decode(parts.get("word/document.xml")).replace('<w:footnoteReference w:id="1"/>', '<w:footnoteReference w:id="1"/><w:footnoteReference w:id="2"/>')));
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  const notes = nodes.filter(node => node.localName === "note");
  assert.deepEqual(notes.map(note => text(note.children[0]!)), ["1", "2"]);
  assert.deepEqual(notes.map(note => [...elements(note)].filter(node => node.localName === "table-cell").map(text)), [["A1", "B1", "A2", "B2"], ["C1", "D1", "C2", "D2"]]);
  assert.notEqual(attr(notes[0]!, "id"), attr(notes[1]!, "id"));
});

it("keeps the ordinary body table outside a frame", async () => {
  const files = new Map([["/source.docx", fixture("body.docx")]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(files.get("/source.odt")!, true);
});
