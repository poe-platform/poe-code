import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
import measurements from "./fixtures/docx-note-language/metrics.json" with {type: "json"};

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
// Recorded actual LibreOffice WASM 24.8.8 output from converter 2.7.2.
for (const route of ["command", "async", "sync"] as const)
for (const sample of measurements)
it(`preserves note language text, font and placement: ${sample.name} (${route})`, async () => {
  const pdf = await convert(new Uint8Array(await readFile(new URL(`./fixtures/docx-note-language/${sample.name}.docx`, import.meta.url))), route);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const start = glyphs.map(g => g.unicode).join("").lastIndexOf("Before");
  const actual = glyphs.slice(start).filter(g => g.unicode.trim()), expected = sample.glyphs.filter(g => g.text.trim());
  assert.equal(actual.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
  for (const [i, glyph] of actual.entries()) {
    const reference = expected[i]!;
    assert.equal(glyph.fontSize, reference.size);
    assert.equal(glyph.fontName, reference.font);
    assert.ok(Math.abs(glyph.matrix[4] - reference.x) < 0.3, `x ${glyph.matrix[4]} expected ${reference.x}`);
    assert.ok(Math.abs(glyph.baselineY - reference.y) < 0.15, `y ${glyph.baselineY} expected ${reference.y}`);
  }
});
const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function note(kind: "footnote" | "endnote", content: string, size = 24, width = 12240, styles = "", paragraph = "") {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p><w:sectPr><w:pgSz w:w="${width}" w:h="15840"/></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr>${paragraph}</w:pPr><w:r><w:${kind}Ref/></w:r>${content}</w:p><w:p>${run("Next", size)}</w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults>${styles}</w:styles>`
  }).map(([name, xml]) => [name, encode(xml)])));
}
function run(text: string, size: number, properties = "") {
  return `<w:r><w:rPr><w:sz w:val="${size * 2}"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
}
for (const kind of ["footnote", "endnote"] as const)
for (const properties of ['<w:lang w:val="de-DE"/>', '<w:lang w:eastAsia="ja-JP"/>', '<w:lang w:bidi="ar-SA"/>', '<w:lang w:val="fr-FR" w:eastAsia="zh-CN" w:bidi="he-IL"/>'])
it(`${kind} admits language attributes without changing ordinary text or geometry: ${properties}`, async () => {
  const actual = await convert(note(kind, run("Straße café İstanbul", 12, properties)), "command");
  const control = await convert(note(kind, run("Straße café İstanbul", 12)), "command");
  assert.deepEqual(actual.getPage(0).evaluateDisplayList(), control.getPage(0).evaluateDisplayList());
});
for (const kind of ["footnote", "endnote"] as const)
it(`${kind} keeps unsupported structures rejected with language metadata`, () => {
  const files = new Map([["/input.docx", note(kind, run("Text", 12, '<w:lang w:val="fr-FR"/><w:unsupported/>'))]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes(`Unsupported DOCX ${kind} content: unsupported`));
  assert.equal(files.has("/input.pdf"), false);
});
for (const kind of ["footnote", "endnote"] as const) for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`${kind} language preserves input and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), input = note(kind, run("Abc xyz", 24, '<w:lang w:val="fr-FR"/>')), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() {if (failure === "cancellation") setTimeout(() => controller.abort(), 0);}},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /byte limit exceeded/i);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

for (const kind of ["footnote", "endnote"] as const)
for (const scope of ["character", "paragraph"] as const)
it(`${kind} preserves ordinary ${scope} style inheritance with language metadata`, async () => {
  const styles = `<w:style w:type="${scope}" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:lang w:val="fr-FR" w:eastAsia="ja-JP" w:bidi="ar-SA"/><w:b/><w:rFonts w:ascii="Courier New"/></w:rPr></w:style><w:style w:type="${scope}" w:styleId="Derived"><w:name w:val="Derived"/><w:basedOn w:val="Base"/></w:style>`;
  const actual = await convert(note(kind, run("café", 12, scope === "character" ? '<w:rStyle w:val="Derived"/>' : ""), 12, 12240, styles, scope === "paragraph" ? '<w:pStyle w:val="Derived"/>' : ""), "command");
  const glyphs = actual.getPage(0).evaluateDisplayList().glyphs;
  const text = glyphs.map(g => g.unicode).join("");
  const word = glyphs.slice(text.indexOf("café"), text.indexOf("café") + 4);
  assert.equal(word.map(g => g.unicode).join(""), "café");
  for (const glyph of word) {
    assert.equal(glyph.fontName, "LiberationMono-Bold");
    assert.equal(glyph.fontSize, 12);
  }
});

for (const kind of ["footnote", "endnote"] as const)
for (const failure of ["none", "storage limit", "cancel publication"] as const)
it(`${kind} language preserves bounded storage and atomic output: ${failure}`, async () => {
  // Force backing-store IO beyond both published and current retained caches.
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(note(kind, run("café", 12, '<w:lang w:val="fr-FR"/>')))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
  const controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
  fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
  fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded caller backing reads"); return read(...args); };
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
  const operation = () => runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
    stdout: {async write() {}}, stderr: {async write() {}}});
  if (failure === "none") {
    assert.equal((await operation()).exitCode, 0);
    assert.ok(largest > 0 && largest <= 16384);
    fs.read = read;
    assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("").includes("café"));
  } else await assert.rejects(operation, (error: unknown) => error === stopped);
  fs.read = read;
  assert.ok(created > 0); assert.equal(closed, created);
  if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  await fs.destroy();
});
