import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixtures = new URL("./fixtures/docx-odd-page/", import.meta.url);
type Reference = {cases: {input: string; filter: string; pages: {text: string; size: number[]; glyphs: [string, number, number, string, number][]}[]}[]};
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route, filter = "pdf") {
  const fs = createMemoryFuseFileSystem(), original = new Uint8Array(input), files = new Map([["/input.docx", input]]);
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
  const args = ["--headless", "--convert-to", filter, "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const retained = route === "command" || route === "file";
    assert.equal(Buffer.compare(retained ? await readFuseFile(fs, "/input.docx") : files.get("/input.docx")!, original), 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), retained ? ["input.docx", "input.pdf"] : ["input.docx"]);
    return PdfDocument.load(retained ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!);
  } finally { await fs.destroy(); }
}

// Run the recorded behavior matrix once for each renderer. The wrappers share those renderers.
for (const directory of ["docx-odd-page", "docx-even-page", "docx-next-column"]) {
  const fixtures = new URL(`./fixtures/${directory}/`, import.meta.url);
  const reference: Reference = JSON.parse(readFileSync(new URL("reference.json", fixtures), "utf8"));
  for (const route of ["command", "sync"] as const) for (const fixture of reference.cases) {
    it(`matches WASM section start/control layout (${route}, ${fixture.input}, ${fixture.filter})`, async () => {
      const pdf = await convert(readFileSync(new URL(fixture.input, fixtures)), route, fixture.filter);
      assert.equal(pdf.pageCount, fixture.pages.length);
      for (const [index, expected] of fixture.pages.entries()) {
        const page = pdf.getPage(index);
        assert.equal(page.extractText().trim(), expected.text);
        assert.deepEqual([page.width, page.height], expected.size);
        const glyphs = page.evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
        assert.equal(glyphs.length, expected.glyphs.length);
        for (const [i, [char, x, y, font, size]] of expected.glyphs.entries()) {
          const glyph = glyphs[i]!;
          assert.equal(glyph.unicode, char);
          if (!i || expected.glyphs[i - 1]![2] !== y) assert.ok(Math.abs(glyph.matrix[4] - x) <= 0.11);
          assert.ok(Math.abs(page.height - glyph.baselineY - y) <= 0.11);
          assert.equal(glyph.fontSize, size);
          assert.ok(glyph.fontName.includes(font), glyph.fontName);
        }
        if (!expected.text) assert.equal(page.getContentAst().length, 0, "parity page must be genuinely empty");
      }
    });
  }
}
for (const route of ["file", "async"] as const) it(`keeps logical PAGE values through the ${route} API`, async () => {
  const pdf = await convert(readFileSync(new URL("section-pages-next-oddPage-prior1-skip1.docx", fixtures)), route);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), ["A1 Section1", "B2 Section3"]);
});

for (const route of ["file", "async"] as const) for (const skip of [true, false]) it(`keeps even-page logical PAGE values through the ${route} API (skip=${skip})`, async () => {
  const input = readFileSync(new URL("./fixtures/docx-even-page/section-pages-next-evenPage-prior2-skip1.docx", import.meta.url));
  const pdf = await convert(input, route, `pdf:writer_pdf_Export:${JSON.stringify({IsSkipEmptyPages: skip})}`);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), skip ? ["A1 Section1", "A2 Section2", "B3 Section4"] : ["A1 Section1", "A2 Section2", "", "B3 Section4"]);
});

const section = (type: string) => `<w:sectPr><w:type w:val="${type}"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`;
const paragraph = (label: string, properties = "", end = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${label}</w:t></w:r><w:fldSimple w:instr="PAGE"><w:r><w:t>99</w:t></w:r></w:fldSimple>${end}</w:p>`;
function document(body: string) {
  const entries = Object.fromEntries(readZipArchiveEntries(readFileSync(new URL("section-pages-next-oddPage-prior1-skip1.docx", fixtures))));
  entries["word/document.xml"] = new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`);
  return createStoredZipArchive(entries);
}
for (const route of ["command", "sync"] as const) {
  for (const kind of ["nextColumn", "nextPage", "continuous", ""]) it(`continues single-column nextColumn into a third ${kind || "default"} section (${route})`, async () => {
    const input = document(paragraph("A", section("nextPage")) + paragraph("B", section("nextColumn")) + paragraph("C") + (kind ? section(kind) : "<w:sectPr/>"));
    const pdf = await convert(input, route);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), kind === "continuous" ? ["A1", "B2\nC2"] : ["A1", "B2", "C3"]);
  });
  for (const columns of ["", '<w:cols/>', '<w:cols w:num="1"/>']) it(`starts nextColumn on a new page with omitted compatibility and ${columns || "omitted columns"} (${route})`, async () => {
    const input = createStoredZipArchive({
      ...Object.fromEntries(readZipArchiveEntries(document(paragraph("A", section("nextPage")) + paragraph("B") + `<w:sectPr><w:type w:val="nextColumn"/>${columns}</w:sectPr>`))),
      "word/settings.xml": new TextEncoder().encode('<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>')
    });
    const pdf = await convert(input, route);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), ["A1", "B2"]);
  });
}
for (const route of ["file", "async"] as const) it(`keeps single-column nextColumn PAGE values through the ${route} API`, async () => {
  const pdf = await convert(document(paragraph("A", section("nextPage")) + paragraph("B") + section("nextColumn")), route);
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), ["A1", "B2"]);
});

for (const route of ["command", "sync"] as const) {
  for (const [kind, expected] of [["oddPage", ["A1", "B3", "C5"]], ["nextColumn", ["A1", "B3", "C4"]], ["nextPage", ["A1", "B3", "C4"]], ["continuous", ["A1", "B3\nC3"]]] as const)
  for (const skip of [true, false]) it(`continues logical numbering into a third ${kind} section (${route}, skip=${skip})`, async () => {
    const input = document(paragraph("A", section("nextPage")) + paragraph("B", section("oddPage")) + paragraph("C") + section(kind));
    const pdf = await convert(input, route, `pdf:writer_pdf_Export:${JSON.stringify({IsSkipEmptyPages: skip})}`);
    const pages: string[] = [...expected];
    if (!skip) { pages.splice(1, 0, ""); if (kind === "oddPage") pages.splice(3, 0, ""); }
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), pages);
  });
  for (const prior of [1, 2]) for (const kind of ["evenPage", "oddPage", "nextPage", "continuous"]) for (const skip of [true, false])
  it(`continues an even-page section into a third ${kind} section (${route}, prior=${prior}, skip=${skip})`, async () => {
    const input = document((prior === 2 ? paragraph("A", "", '<w:r><w:br w:type="page"/></w:r>') : "") + paragraph("A", section("nextPage")) + paragraph("B", section("evenPage")) + paragraph("C") + section(kind));
    const second = prior === 1 ? 2 : 4, third = kind === "continuous" ? second : second + (kind === "evenPage" ? 2 : 1);
    const pages = prior === 1 ? ["A1"] : ["A1", "A2", ...(!skip ? [""] : [])];
    pages.push(kind === "continuous" ? `B${second}\nC${third}` : `B${second}`);
    if (kind !== "continuous") { if (!skip && kind === "evenPage") pages.push(""); pages.push(`C${third}`); }
    const pdf = await convert(input, route, `pdf:writer_pdf_Export:${JSON.stringify({IsSkipEmptyPages: skip})}`);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), pages);
  });
  for (const overlap of ["before", "explicit"] as const) it(`does not duplicate an overlapping ${overlap} page break (${route})`, async () => {
    const input = document(paragraph("A", section("nextPage"), overlap === "explicit" ? '<w:r><w:br w:type="page"/></w:r>' : "") + paragraph("B", overlap === "before" ? "<w:pageBreakBefore/>" : "") + section("oddPage"));
    const pdf = await convert(input, route);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), ["A1", "B3"]);
  });
  it(`carries odd-page numbering beyond a single digit (${route})`, async () => {
    const input = document(Array.from({length: 6}, (_, index) => paragraph("P", index < 5 ? section(index ? "oddPage" : "nextPage") : "")).join("") + section("oddPage"));
    const pdf = await convert(input, route);
    assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), ["P1", "P3", "P5", "P7", "P9", "P11"]);
  });
}

for (const parity of ["odd", "even", "column"]) for (const [route, failure] of [["command", "none"], ["command", "input limit"], ["command", "storage limit"], ["command", "output limit"], ["command", "cancel publication"], ["file", "output limit"]] as const)
it(`preserves bounded I/O, cleanup and atomic ${parity}-page publication (${route}, ${failure})`, async () => {
  const source = parity === "column" ? document(paragraph("A", section("nextPage")) + paragraph("B") + section("nextColumn"))
    : readFileSync(new URL(`./fixtures/docx-${parity}-page/section-pages-next-${parity}Page-prior${parity === "odd" ? 1 : 2}-skip1.docx`, import.meta.url));
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(source)), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    fs.read = async (...args) => { assert.ok(args[3] <= 16384); return read(...args); };
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384);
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
    const args = ["--convert-to", 'pdf:writer_pdf_Export:{"IsSkipEmptyPages":false}', "/input.docx"];
    const limits = failure === "output limit" ? {maxOutputBytes: 10} : failure === "input limit" ? {maxInputBytes: input.length - 1} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : failure === "input limit" ? {message: "Input byte limit exceeded"} : (error: unknown) => error === stopped);
    fs.read = read;
    assert.ok(created > 0 && writes > 0); assert.equal(closed, created);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    else {
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).extractText().trim()), parity === "column" ? ["A1", "B2"] : parity === "odd" ? ["A1 Section1", "", "B2 Section3"] : ["A1 Section1", "A2 Section2", "", "B3 Section4"]);
      if (parity !== "column") assert.equal(pdf.getPage(parity === "odd" ? 1 : 2).getContentAst().length, 0);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
