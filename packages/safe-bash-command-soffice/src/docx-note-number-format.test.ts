import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Kind = "footnote" | "endnote";
type Route = "sync" | "async" | "file" | "command";
function fixture(kind: Kind, format?: string, globalFormat?: string, start = 1) {
  const entries = readZipArchiveEntries(readFileSync(new URL(`./fixtures/docx-note-number-format/${kind}.docx`, import.meta.url)));
  const properties = (value: string) => `<w:${kind}Pr><w:numFmt w:val="${value}"/><w:numStart w:val="${start}"/></w:${kind}Pr>`;
  if (format !== undefined) entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace("<w:pgSz", properties(format) + "<w:pgSz")));
  if (globalFormat !== undefined) entries.set("word/settings.xml", encode(new TextDecoder().decode(entries.get("word/settings.xml")).replace("</w:settings>", properties(globalFormat) + "</w:settings>")));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array, route: Route, success = true) {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!success) { assert.deepEqual(output, previous); return; }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); }
}
// Recorded LibreOffice WASM 24.8.8 (converter 2.7.2) labels for these supplied controls.
const formats = {decimal: ["1", "2"], upperRoman: ["I", "II"], lowerRoman: ["i", "ii"], upperLetter: ["A", "B"], lowerLetter: ["a", "b"]};
const cases = [
  ...Object.entries(formats).map(([format, labels]) => ({format, labels, start: 1})),
  {format: "chicago", start: 1, labels: ["*", "†"]},
  {format: "chicago", start: 3, labels: ["‡", "§"]},
  {format: "chicago", start: 4, labels: ["§", "**"]},
  {format: "chicago", start: 9, labels: ["***", "†††"]},
  // Recorded WASM labels use repeated letters, not spreadsheet column names.
  {format: "upperLetter", start: 26, labels: ["Z", "AA"]},
  {format: "upperLetter", start: 27, labels: ["AA", "BB"]},
  {format: "upperLetter", start: 52, labels: ["ZZ", "AAA"]},
  {format: "lowerLetter", start: 26, labels: ["z", "aa"]},
  {format: "lowerLetter", start: 27, labels: ["aa", "bb"]},
  {format: "lowerLetter", start: 52, labels: ["zz", "aaa"]}
];
// Exercise both renderers; the shared async entry points have recorded controls below.
for (const route of ["sync", "command"] as const)
for (const kind of ["footnote", "endnote"] as const) {
  for (const {format, labels, start} of cases) it(`renders matching ${format} ${kind} references and labels from ${start} (${route})`, async () => {
    const pdf = (await convert(fixture(kind, format, undefined, start), route))!;
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs, text = glyphs.map(glyph => glyph.unicode).join("");
    const expected = `Before ${labels[0]}after.Before ${labels[1]}after.Second body paragraph.${labels[0]}Before Abc xyz AfterSecond paragraph${labels[1]}Before Note two AfterSecond paragraph`;
    assert.equal(text, expected);
    for (const [index, label] of labels.entries()) {
      const bodyStart = text.indexOf(`Before ${label}after.`) + "Before ".length;
      const noteStart = text.indexOf(`${label}Before ${index ? "Note two" : "Abc xyz"}`);
      const body = glyphs.slice(bodyStart, bodyStart + label.length), note = glyphs.slice(noteStart, noteStart + label.length);
      assert.ok(body.every(g => g.fontSize < glyphs[bodyStart - 1]!.fontSize));
      assert.ok(note.every(g => g.fontSize === glyphs[noteStart + label.length]!.fontSize));
      assert.ok(body[0]!.baselineY > note[0]!.baselineY);
      // LibreOffice WASM paints the note label one 720dpi device pixel from the margin.
      assert.equal(note[0]!.matrix[4], 90.1);
      if (label.length > 1) {
        assert.ok(body[1]!.matrix[4] > body[0]!.matrix[4]);
        assert.ok(note[1]!.matrix[4] > note[0]!.matrix[4]);
      }
      assert.ok(glyphs[bodyStart + label.length]!.matrix[4] > body.at(-1)!.matrix[4]);
      assert.ok(glyphs[noteStart + label.length]!.matrix[4] > note.at(-1)!.matrix[4]);
    }
  });
  for (const format of ["upperLetter", "chicago"]) it(`bounds expanded ${kind} ${format} labels atomically (${route})`, async () => {
    await convert(fixture(kind, format, undefined, 2147483647), route, false);
  });
  it(`keeps explicit and omitted default ${kind} formats identical (${route})`, async () => {
    const implicit = (await convert(fixture(kind), route))!, explicit = (await convert(fixture(kind, kind === "footnote" ? "decimal" : "lowerRoman"), route))!;
    assert.equal(explicit.pageCount, implicit.pageCount);
    assert.deepEqual(explicit.getPage(0).evaluateDisplayList(), implicit.getPage(0).evaluateDisplayList());
  });
  it(`rejects unsupported ${kind} numbering atomically (${route})`, async () => {
    await convert(fixture(kind, "unknown"), route, false);
  });
}
for (const kind of ["footnote", "endnote"] as const)
for (const format of ["upperLetter", "chicago"]) it(`inherits global ${kind} ${format} format and lets section format override it`, async () => {
  const global = (await convert(fixture(kind, undefined, format), "command"))!;
  const section = (await convert(fixture(kind, format), "command"))!;
  assert.deepEqual(global.getPage(0).evaluateDisplayList(), section.getPage(0).evaluateDisplayList());
  const override = (await convert(fixture(kind, format, "lowerRoman"), "command"))!;
  assert.deepEqual(override.getPage(0).evaluateDisplayList(), section.getPage(0).evaluateDisplayList());
});

it("uses each endnote section format without restarting the document counter", async () => {
  const entries = readZipArchiveEntries(fixture("endnote", "upperLetter", "lowerLetter"));
  entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace("<w:p>", '<w:p><w:pPr><w:sectPr><w:endnotePr><w:numFmt w:val="upperRoman"/></w:endnotePr></w:sectPr></w:pPr>')));
  const pdf = (await convert(createStoredZipArchive(Object.fromEntries(entries)), "command"))!;
  assert.equal(pdf.pageCount, 2);
  const text = Array.from({length: pdf.pageCount}, (_, i) => pdf.getPage(i).evaluateDisplayList().glyphs.map(g => g.unicode).join("")).join("");
  assert.ok(text.includes("Before Iafter.") && text.includes("Before Bafter."), text);
  assert.ok(text.includes("IBefore Abc xyz After") && text.includes("BBefore Note two After"), text);
});

for (const [route, kind, format, start, last] of [
  ["file", "footnote", "upperLetter", 52, "AAA"],
  ["command", "endnote", "chicago", 9, "†††"],
  ["file", "endnote", "upperRoman", 3999, "MMMM"]
] as const)
for (const failure of ["none", "storage limit", "cancel publication", "output limit"] as const)
it(`${kind} ${format} formats preserve bounded storage and atomic output: ${failure} (${route})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(fixture(kind, format, undefined, start))), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384, "bounded backing writes");
        if (++writes === 8 && failure === "storage limit") throw stopped;
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        largest = Math.max(largest, bytes.length);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0 && writes > 0); assert.equal(closed, created);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    else assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).extractText().includes(last));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const route of ["sync", "command"] as const)
for (const kind of ["footnote", "endnote"] as const)
it(`combines ${kind} number formats with authored starting numbers (${route})`, async () => {
  const entries = readZipArchiveEntries(fixture(kind, "upperRoman"));
  entries.set("word/document.xml", encode(new TextDecoder().decode(entries.get("word/document.xml")).replace('<w:numStart w:val="1"/>', '<w:numStart w:val="5"/>')));
  const pdf = (await convert(createStoredZipArchive(Object.fromEntries(entries)), route))!;
  const text = pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
  assert.ok(text.includes("Before Vafter.") && text.includes("Before VIafter."), text);
  assert.ok(text.includes("VBefore Abc xyz After") && text.includes("VIBefore Note two After"), text);
});

// Recorded from LibreOffice WASM 24.8.8, converter 2.7.2; no runtime oracle.
const chicagoReference = JSON.parse(readFileSync(new URL("./fixtures/docx-note-chicago/reference.json", import.meta.url), "utf8")) as {
  name: string; pages: number; text: string; markers: {index: number; x: number; y: number}[];
}[];
for (const route of ["sync", "async", "file", "command"] as const)
for (const reference of chicagoReference.filter(value => route === "sync" || route === "command" || value.name.endsWith("-chicago-9"))) it(`matches supplied ${reference.name} (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-chicago/${reference.name}.docx`, import.meta.url)));
  const pdf = (await convert(input, route))!;
  assert.equal(pdf.pageCount, reference.pages);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join(""), reference.text);
  for (const marker of reference.markers) {
    assert.ok(Math.abs(glyphs[marker.index]!.matrix[4] - marker.x) < 0.15, "reference/label horizontal position");
    assert.ok(Math.abs(glyphs[marker.index]!.baselineY - marker.y) < 0.15, "reference/label baseline");
  }
});
