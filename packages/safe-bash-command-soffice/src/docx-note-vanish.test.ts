import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-note-vanish/metrics.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally { await fs.destroy(); }
}
// Original DOCX inputs and compact measurements from actual LibreOffice WASM
// 24.8.8 (converter 2.7.2). Geometry assertions include the note label and both
// paragraphs; unrelated body-reference formatting is outside this regression.
for (const route of ["command", "async", "sync"] as const)
for (const sample of measurements)
it(`matches WASM visible/hidden note runs: ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-vanish/${sample.name}.docx`, import.meta.url)));
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  assert.equal(text, sample.text);
  const start = text.lastIndexOf("Before") - 1;
  const actual = glyphs.slice(start).filter(g => g.unicode.trim()), expected = sample.glyphs.filter(g => g.text.trim());
  assert.equal(actual.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
  for (const [index, glyph] of actual.entries()) {
    const reference = expected[index]!;
    assert.equal(glyph.fontSize, reference.size);
    assert.equal(glyph.fontName, reference.font);
    assert.ok(Math.abs(glyph.matrix[4] - reference.x) < 0.3, `x ${glyph.matrix[4]} expected ${reference.x}`);
    assert.ok(Math.abs(glyph.baselineY - reference.y) < 0.15, `y ${glyph.baselineY} expected ${reference.y}`);
  }
});

const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", properties: string, hidden = false) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/><w:t>Before</w:t></w:r><w:r><w:rPr><w:rStyle w:val="Derived"/>${properties}</w:rPr><w:t>Abc xyz</w:t></w:r><w:r><w:t>After</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:b/>${hidden ? "<w:vanish/>" : ""}</w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
for (const kind of ["footnote", "endnote"] as const)
for (const value of ["0", "false", "off"])
it(`${kind} visible reset ${value} preserves complete layout, labels and separators`, async () => {
  for (const route of ["command", "sync"] as const) {
    const control = await convert(note(kind, ""), route);
    for (const inherited of [false, true]) {
      const actual = await convert(note(kind, `<w:vanish w:val="${value}"/>`, inherited), route);
      assert.deepEqual(actual.getPage(0).evaluateDisplayList(), control.getPage(0).evaluateDisplayList());
    }
  }
});
for (const kind of ["footnote", "endnote"] as const)
it(`${kind} rejects unsupported structures alongside visible resets atomically`, async () => {
  const input = note(kind, '<w:vanish w:val="0"/><w:unsupported/>'), previous = encode("previous PDF");
  for (const sync of [false, true]) {
    const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
    const args = ["--convert-to", "pdf", "/input.docx"];
    const result = sync ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(`Unsupported DOCX ${kind} content: unsupported`), result.stderr);
    assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", previous]]));
  }
});
for (const failure of ["none", "input limit", "output limit", "storage limit", "cancel publication"] as const)
it(`visible note reset preserves bounded storage and atomic output: ${failure}`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(note("footnote", '<w:vanish w:val="0"/>', true))), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), previous = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
  fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
  fs.read = async (...args) => {assert.ok(args[3] <= 16384, "bounded caller backing reads"); return read(...args);};
  fs.write = async (...args) => {
    if (scratch.has(args[1])) {
      assert.ok(args[3].length <= 16384, "bounded caller backing writes");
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
  try {
    const operation = () => runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
      fs.read = read;
      assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).extractText().includes("Abc xyz"));
    } else await assert.rejects(operation, failure === "input limit" || failure === "output limit" ? /byte limit exceeded/i : (error: unknown) => error === stopped);
    fs.read = read;
    if (failure !== "input limit") assert.ok(created > 0);
    assert.equal(closed, created);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
