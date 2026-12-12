import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import measurements from "./fixtures/docx-table-emphasis-marks/metrics.json" with {type: "json"};
import scriptMeasurements from "./fixtures/docx-table-emphasis-marks/script-metrics.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  let largestWrite = 0;
  const scratch = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {largestWrite = Math.max(largestWrite, args[3].byteLength); return fs.write!(...args);}
  };
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const context = {fs: filesystem, cwd: "/", signal: new AbortController().signal};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {...context, filesystem, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})
      : await createSofficeCommand().execute({...context, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    if (route === "command" || route === "file") {
      assert.equal(scratch.size, 0, "all temporary handles released");
      assert.ok(largestWrite <= 65536, `bounded writes: ${largestWrite}`);
    }
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function close(actual: number, expected: number, label: string, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}

// Recorded LibreOffice WASM 24.8.8.0, core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1.
for (const route of ["command", "file", "async", "sync"] as const) for (const sample of [...measurements, ...scriptMeasurements])
it(`retains DOCX table character emphasis ${sample.name} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-table-emphasis-marks/${sample.name}.docx`, import.meta.url)));
  const {glyphs, paths} = await convert(input, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Before HH HH AfterSecond body paragraph.");
  const marked = glyphs.filter(g => g.unicode === "H"), next = glyphs.find(g => g.unicode === "S")!;
  // The buffered renderer already places the plain table 11pt lower and the
  // following paragraph 14pt lower. Preserve those unrelated controls.
  const tableOffset = route === "sync" ? 11 : 0, nextOffset = route === "sync" ? 14 : 0;
  close(792 - marked[0]!.baselineY - tableOffset, sample.bodyY, "first baseline", 0.051);
  close(792 - next.baselineY - nextOffset, sample.nextY, "next paragraph baseline", 0.051);
  for (const [index, glyph] of marked.entries()) {
    assert.equal(glyph.fontSize, sample.size);
    close(glyph.matrix[4]!, sample.glyphX[index]!, "glyph origin and advance", 0.15);
  }
  const marks = paths.filter(p => p.fillColor?.r === 0 && p.fillColor.g === 0 && p.fillColor.b === 0);
  assert.equal(marks.length, sample.marks.length, "one mark per visible glyph, none over spaces or resets");
  for (const [index, mark] of marks.entries()) {
    const points = mark.segments.flatMap(segment => "x" in segment ? [[segment.x, 792 - segment.y - tableOffset]] : []);
    const bounds = [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
    for (let edge = 0; edge < 4; edge++) close(bounds[edge]!, sample.marks[index]![edge]!, "mark ink bounds", 0.2);
    assert.equal(mark.segments.filter(s => s.kind === "close").length, sample.name === "circle" ? 2 : 1, "circle has an open center");
  }
});

for (const route of ["command", "file"] as const) for (const failure of ["input limit", "output limit", "cancellation"] as const) it(`keeps table emphasis conversion atomic on ${failure} (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-table-emphasis-marks/direct.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem(), previous = Uint8Array.of(1, 2, 3), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/doc.docx", input); await writeFuseFile(fs, "/doc.pdf", previous);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    const filesystem = {...fs, async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {
      if (failure === "cancellation") controller.abort();
      return fs.publish!(...args);
    }};
    const args = ["--convert-to", "pdf", "/doc.docx"], io = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {filesystem, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
        ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io
      }), failure === "cancellation" ? {name: "AbortError"} : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  } finally { await fs.destroy(); }
});


for (const route of ["command", "sync"] as const) for (const kind of ["dot", "circle", "comma", "underDot"])
it(`preserves colored inherited marks, reset runs and following rows (${kind}, ${route})`, async () => {
  const input = (marked: boolean) => createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      <w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:p>
        <w:r><w:rPr><w:rStyle w:val="Marked"/><w:outline/></w:rPr><w:t>HH HH</w:t></w:r>
        <w:r><w:rPr><w:rStyle w:val="Marked"/><w:em w:val="none"/></w:rPr><w:t>Reset</w:t></w:r>
      </w:p><w:p><w:r><w:t>Following paragraph</w:t></w:r></w:p></w:tc></w:tr>
      <w:tr><w:tc><w:p><w:r><w:t>Next row</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
      <w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
      <w:style w:type="character" w:styleId="Marked"><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>
      <w:color w:val="CC0000"/><w:em w:val="${marked ? kind : "none"}"/></w:rPr></w:style></w:styles>`)
  });
  const actual = await convert(input(true), route), plain = await convert(input(false), route);
  assert.equal(actual.glyphs.map(g => g.unicode).join(""), "HH HHResetFollowing paragraphNext rowBody");
  const marks = actual.paths.filter(p => p.fillColor?.r === 0.8 && p.fillColor.g === 0 && p.fillColor.b === 0);
  assert.equal(marks.length, 4);
  assert.equal(plain.paths.length, 0);
  for (const glyph of actual.glyphs.filter(g => g.unicode === "H")) {
    assert.equal(glyph.fontSize, 12);
    assert.deepEqual(glyph.outline?.fillColor, {r: 1, g: 1, b: 1});
    assert.deepEqual(glyph.outline?.strokeColor, {r: 0.8, g: 0, b: 0});
  }
  for (const character of ["F", "N", "B"]) {
    const expected = plain.glyphs.find(g => g.unicode === character)!;
    const glyph = actual.glyphs.find(g => g.unicode === character)!;
    close(expected.baselineY - glyph.baselineY, 3.35, "clearance reaches following paragraphs, rows and body", 0.051);
  }
});
