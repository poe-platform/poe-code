import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "sync" | "async" | "file" | "command";
const fixture = (restart: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-footnote-restart/${restart}.docx`, import.meta.url)));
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
// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: eachPage = [1, 1], continuous/omitted = [1, 2].
for (const route of ["sync", "async", "command"] as const) {
  for (const restart of ["eachPage", "continuous", "none"]) it(`matches two-page footnote restart control: ${restart} (${route})`, async () => {
    const pdf = (await convert(fixture(restart), route))!;
    assert.equal(pdf.pageCount, 2);
    for (let index = 0; index < 2; index++) {
      const marker = String(restart === "eachPage" ? 1 : index + 1);
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(g => g.unicode).join(""), `Before ${marker}after.${index ? "Second body paragraph." : ""}${marker}Before ${index ? "Note two" : "Abc xyz"} AfterSecond paragraph`);
      const body = glyphs[7]!, label = glyphs.find(g => g.unicode === marker && g.baselineY < 150)!;
      assert.ok(body.baselineY > label.baselineY);
      assert.equal(label.matrix[4], 90.1);
    }
  });
  it(`keeps explicit continuous layout identical to omitted (${route})`, async () => {
    const explicit = (await convert(fixture("continuous"), route))!, omitted = (await convert(fixture("none"), route))!;
    for (let page = 0; page < 2; page++) assert.deepEqual(explicit.getPage(page).evaluateDisplayList(), omitted.getPage(page).evaluateDisplayList());
  });
  it(`restarts after automatic text wrapping, keeping both labels synchronized (${route})`, async () => {
    const pdf = (await convert(wrapped(), route))!;
    assert.equal(pdf.pageCount, 2);
    const first = pdf.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
    assert.ok(first.includes("Alpha1tail") && first.includes("1First note"), first);
    const last = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
    assert.ok(last.includes("Omega1tail") && last.includes("1Last note"), last);
    assert.ok(first.includes("Wrapped filler words") && last.includes("Wrapped filler words"));
  });
  for (const failure of ["eachSect", "invalid"]) it(`rejects unsupported restart atomically: ${failure} (${route})`, async () => {
    await convert(wrapped(failure), route, false);
  });
}
// LibreOffice WASM 24.8.8 wraps this short filler across both small pages.
function wrapped(restart = "eachPage", globalRestart?: string) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const properties = (value: string) => `<w:footnotePr><w:numRestart w:val="${value}"/></w:footnotePr>`;
  const p = (text: string, id?: number) => `<w:p><w:r><w:t>${text}</w:t></w:r>${id ? `<w:r><w:footnoteReference w:id="${id}"/></w:r><w:r><w:t>tail</w:t></w:r>` : ""}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>',
    "_rels/.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="document" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body>${p("Alpha", 1)}${p("Wrapped filler words ".repeat(20))}${p("Omega", 2)}<w:sectPr><w:pgSz w:w="5760" w:h="4320"/><w:pgMar w:top="720" w:bottom="720" w:left="720" w:right="720"/>${restart ? properties(restart) : ""}</w:sectPr></w:body></w:document>`,
    "word/settings.xml": `<w:settings xmlns:w="${w}">${globalRestart ? properties(globalRestart) : ""}</w:settings>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`,
    "word/_rels/document.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/><Relationship Id="styles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="1">${p("First note")}</w:footnote><w:footnote w:id="2">${p("Last note")}</w:footnote></w:footnotes>`
  }).map(([name, text]) => [name, encode(text)])));
}

it("inherits global eachPage and lets the section override it", async () => {
  const global = (await convert(wrapped("", "eachPage"), "command"))!, section = (await convert(wrapped(), "command"))!;
  for (let page = 0; page < section.pageCount; page++) assert.deepEqual(global.getPage(page).evaluateDisplayList(), section.getPage(page).evaluateDisplayList());
  const override = (await convert(wrapped("continuous", "eachPage"), "command"))!;
  assert.ok(override.getPage(override.pageCount - 1).evaluateDisplayList().glyphs.map(g => g.unicode).join("").includes("Omega2tail"));
});

for (const route of ["sync", "command"] as const) it(`counts multiple references per page and reflows multi-digit labels (${route})`, async () => {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const letters = "ABCDEFGHIJKLMN";
  const reference = (letter: string, index: number) => `<w:r><w:t>${letter}</w:t><w:footnoteReference w:id="${index + 1}"/><w:t>tail </w:t></w:r>`;
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p>${Array.from(letters.slice(0, 12), reference).join("")}</w:p><w:p><w:r><w:br w:type="page"/></w:r>${Array.from(letters.slice(12), (letter, index) => reference(letter, index + 12)).join("")}</w:p><w:sectPr><w:footnotePr><w:numRestart w:val="eachPage"/><w:numStart w:val="9"/></w:footnotePr></w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": '<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes" Target="footnotes.xml"/></Relationships>',
    "word/footnotes.xml": `<w:footnotes xmlns:w="${w}">${Array.from(letters, (letter, index) => `<w:footnote w:id="${index + 1}"><w:p><w:r><w:footnoteRef/><w:t>Note${letter}</w:t></w:r></w:p></w:footnote>`).join("")}</w:footnotes>`
  }).map(([name, text]) => [name, encode(text)])));
  const pdf = (await convert(input, route))!;
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const text = pdf.getPage(page).evaluateDisplayList().glyphs.map(g => g.unicode).join("");
    for (const [index, letter] of Array.from(page ? "MN" : letters.slice(0, 12)).entries()) {
      const number = index + 9;
      assert.ok(text.includes(`${letter}${number}tail`) && text.includes(`${number}Note${letter}`), text);
    }
  }
});

it("cancels buffered asynchronous conversion without replacing source or output", async () => {
  const input = fixture("eachPage"), saved = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const controller = new AbortController(), stopped = new Error("cancel footnote numbering");
  controller.abort(stopped);
  await assert.rejects(runSofficeCli(["--convert-to", "pdf", "/input.docx"], files, "/", {signal: controller.signal}), error => error === stopped);
  assert.deepEqual(files.get("/input.docx"), input);
  assert.deepEqual(files.get("/input.pdf"), saved);
});

for (const route of ["file", "command"] as const)
for (const failure of ["none", "storage limit", "cancel publication", "output limit"] as const)
it(`footnote restarts preserve bounded storage and atomic output: ${failure} (${route})`, async () => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(fixture("eachPage"))), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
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
    else assert.ok(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(1).evaluateDisplayList().glyphs.map(g => g.unicode).join("").includes("Before 1after."));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
