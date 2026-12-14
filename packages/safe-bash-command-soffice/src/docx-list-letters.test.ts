import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { formatCounter, formatDocxCounter } from "./retained-docx-numbering.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "sync" | "async" | "file" | "command";
// Recorded LibreOffice WASM 24.8.8.0, @matbee/libreoffice-converter 2.7.2.
const cases = JSON.parse(readFileSync(new URL("./fixtures/docx-list-letters/wasm.json", import.meta.url), "utf8")) as {name: string; text: string}[];

async function convert(input: Uint8Array, route: Route, success = true) {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    const diagnostic = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, success ? 0 : 1, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!success) {
      assert.ok(diagnostic.includes("DOCX letter label exceeds supported size"), diagnostic);
      assert.deepEqual(output, previous); return;
    }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); }
}

function document(start: number, items = [[1, 0], [1, 0], [1, 0]], text = "Item", width = 12240) {
  const level = (index: number, format: string, value: number, template: string) => `<w:lvl w:ilvl="${index}"><w:start w:val="${value}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${template}"/><w:suff w:val="space"/></w:lvl>`;
  const body = items.map(([id, level]) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...docxMetadata,
    "word/document.xml": docxDocumentPrefix + body + `<w:sectPr><w:pgSz w:w="${width}" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>` + docxDocumentSuffix,
    "word/numbering.xml": `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1">${level(0, "upperLetter", start, "(%1).")}${level(1, "lowerLetter", 27, "%1.(%2)")}</w:abstractNum><w:abstractNum w:abstractNumId="2">${level(0, "upperLetter", start, "(%1).")}${level(1, "lowerLetter", 27, "%1.(%2)")}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="52"/></w:lvlOverride></w:num></w:numbering>`
  }).map(([name, value]) => [name, encode(value)])));
}

for (const sample of cases) it(`matches recorded alphabetic list labels: ${sample.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-letters/${sample.name}.docx`, import.meta.url)));
  const pdf = (await convert(input, "command"))!;
  assert.equal(pdf.pageCount, 1);
  // Compare label content, excluding the separately tracked list indentation.
  assert.equal(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("").split(" ").join(""), sample.text.split(" ").join("").split("\n").join(""));
});

for (const route of ["sync", "async", "file", "command"] as const) {
  it(`keeps independent counters, nested formats, restarts and punctuation (${route})`, async () => {
    const pdf = (await convert(document(27, [[1, 0], [1, 1], [1, 1], [2, 0], [1, 0], [1, 1], [2, 0]]), route))!;
    assert.equal(pdf.extractText().trim(), "(AA). Item\nAA.(aa) Item\nAA.(bb) Item\n(ZZ). Item\n(BB). Item\nBB.(aa) Item\n(AAA). Item");
  });
  it(`preserves ordinary alphabetic labels (${route})`, async () => {
    assert.equal((await convert(document(1), route))!.extractText().trim(), "(A). Item\n(B). Item\n(C). Item");
  });
  it(`bounds large authored alphabetic starts atomically (${route})`, async () => {
    await convert(document(2147483647), route, false);
  });
}

for (const route of ["sync", "command"] as const) it(`fits wrapped body text after longer letter labels (${route})`, async () => {
  const pdf = (await convert(document(53, [[1, 0]], "First second third fourth", 4320), route))!;
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), "(AAA).Firstsecondthirdfourth");
  assert.ok(new Set(glyphs.map(g => g.baselineY)).size > 1, "body text wraps");
  for (const glyph of glyphs) assert.ok(glyph.matrix[4] >= 72 && glyph.matrix[4] + glyph.advanceWidth <= 144.01, `glyph ${glyph.unicode} fits: ${glyph.matrix[4]} + ${glyph.advanceWidth}`);
});

for (const route of ["file", "command"] as const)
for (const failure of ["none", "storage limit", "cancel publication", "output limit"] as const)
it(`letter lists preserve bounded storage and atomic output: ${failure} (${route})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(document(52))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}), fs = createMemoryFuseFileSystem(), saved = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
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
    else assert.equal(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).extractText().trim(), "(ZZ). Item\n(AAA). Item\n(BBB). Item");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});

it("bounds repeated letters before allocation and preserves field numbering", () => {
  assert.equal(formatDocxCounter(425984, "upperLetter"), "Z".repeat(16384));
  assert.equal(formatDocxCounter(425959, "lowerLetter"), "a".repeat(16384));
  for (const value of [425985, 2147483647, Number.MAX_SAFE_INTEGER]) {
    assert.throws(() => formatDocxCounter(value, "upperLetter"), {message: "DOCX letter label exceeds supported size"});
  }
  assert.equal(formatCounter(28, "upperLetter"), "AB");
  assert.equal(formatCounter(52, "lowerLetter"), "az");
});
