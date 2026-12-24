import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const sentence = "One two three four five six seven eight nine ten.";
function document(width = 120, mode = 15, alignment = "both", text = sentence, uri = "http://schemas.microsoft.com/office/word") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const font = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/>';
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document ${ns}><w:body><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:right="${(432 - width) * 20}"/><w:jc w:val="${alignment}"/><w:rPr>${font}</w:rPr></w:pPr><w:r><w:rPr>${font}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`,
    "word/settings.xml": `<w:settings ${ns}><w:compat>${mode === 0 ? "" : `<w:compatSetting w:name="compatibilityMode" w:uri="${uri}" w:val="${mode}"/>`}</w:compat></w:settings>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
}
const args = ["--headless", "--convert-to", "pdf", "--outdir", "/", "/input.docx"];
async function convert(input: Uint8Array, route: "sync" | "bytes" | "file" | "command") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.deepEqual([page.width, page.height], [612, 792]);
    const glyphs = page.evaluateDisplayList().glyphs;
    assert.ok(glyphs.every(g => g.fontSize === 12 && g.fontName?.includes("LiberationSans")));
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      route === "sync" || route === "bytes" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    return [...new Set(glyphs.map(g => g.baselineY))].map(y => glyphs.filter(g => g.baselineY === y));
  } finally { await fs.destroy(); }
}

// Recorded Matbee LibreOffice WASM 2.7.2: five widths × modes 14/15,
// plus missing/16 at 120pt, for left, both and distribute.
// Compare physical baselines: a distributed final line may span extraction blocks.
// One matrix per distinct renderer; byte/file wrappers share those renderers.
for (const route of ["sync", "command"] as const) {
  for (const width of [114, 118, 120, 124, 130]) for (const mode of width === 120 ? [0, 14, 15, 16] : [14, 15]) for (const alignment of ["left", "both", "distribute"]) {
    it(`matches Writer justified-space fitting (${route}, ${width}pt, mode=${mode}, ${alignment})`, async () => {
      const lines = await convert(document(width, mode, alignment), route);
      const expected = width === 130 ? ["One two three four five", "six seven eight nine ten."]
        : width >= 124 || width === 120 && mode >= 15 && alignment !== "left" ? ["One two three four five", "six seven eight nine", "ten."]
          : ["One two three four", "five six seven eight", "nine ten."];
      assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")),
        expected.map((line, index) => line + (alignment === "left" && index < expected.length - 1 && !(width === 124 && index === 0) ? " " : "")));
      for (const [index, row] of lines.entries()) {
        // Writer retains the wrap blank in left-aligned PDFs; it is outside visible ink.
        const line = alignment === "left" && row.at(-1)!.unicode === " " ? row.slice(0, -1) : row;
        assert.ok(line.every(g => g.fontSize === 12 && Math.abs(g.baselineY - (708.75 - index * 13.8)) < 0.01));
        assert.equal(line[0]!.matrix[4], 90.1);
        const last = line.at(-1)!, right = last.matrix[4] + last.advanceWidth;
        assert.ok(right <= 90.1 + width + 0.01, `right edge ${right}`);
        if (alignment === "both" && index < lines.length - 1 || alignment === "distribute" && line.some(g => g.unicode === " ")) assert.ok(Math.abs(right - 90.1 - width) < 0.08 * line.filter(g => g.unicode === " ").length + 0.01);
        // Ordinary final lines and single-word distributed lines keep natural spacing.
        // Visible glyphs never scale, even when interword gaps shrink.
        // Integer PDF font widths differ from native advances by at most one 12pt/1000 unit.
        for (let i = 1; i < line.length; i++) if (line[i - 1]!.unicode !== " " && line[i]!.unicode !== " " || index === lines.length - 1 && alignment !== "distribute")
          assert.ok(Math.abs(line[i]!.matrix[4] - line[i - 1]!.matrix[4] - line[i - 1]!.advanceWidth) < 0.013);
      }
    });
  }
  for (const mode of [0, 14, 15, 16]) it(`fits the 200pt long paragraph before distributing its final line (${route}, mode=${mode})`, async () => {
    const text = "One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen end";
    const both = await convert(document(200, mode, "both", text), route);
    const distributed = await convert(document(200, mode, "distribute", text), route);
    assert.ok(both.length > 2);
    assert.deepEqual(distributed.map(line => line.map(g => g.unicode).join("")), both.map(line => line.map(g => g.unicode).join("")));
    assert.deepEqual(distributed.slice(0, -1), both.slice(0, -1));
    const final = distributed.at(-1)!, control = both.at(-1)!;
    assert.equal(final.map(g => g.unicode).join(""), control.map(g => g.unicode).join(""));
    assert.ok(final.some(g => g.unicode === " "));
    const last = final.at(-1)!;
    assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - 290.1) < 0.08 * final.filter(g => g.unicode === " ").length + 0.01);
    assert.ok(last.matrix[4] > control.at(-1)!.matrix[4]);
    for (const [index, glyph] of final.entries()) {
      assert.equal(glyph.baselineY, control[index]!.baselineY);
      assert.ok(Math.abs(glyph.advanceWidth - control[index]!.advanceWidth) < 0.000001);
    }
  });
  for (const [width, mode, first] of [
    [118.05, 15, "One two three four"], [118.1, 15, "One two three four five"],
    [121.35, 14, "One two three four"], [121.4, 14, "One two three four five"]
  ] as const) it(`respects adjacent fitting thresholds (${route}, ${width}pt, mode=${mode})`, async () => {
    const lines = await convert(document(width, mode), route);
    assert.equal(lines[0]!.map(g => g.unicode).join(""), first);
  });
  it(`shrinks an overflowing final line without expanding a short final line (${route})`, async () => {
    const lines = await convert(document(126), route);
    assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")), ["One two three four five", "six seven eight nine ten."]);
    for (const [index, line] of lines.entries()) {
      const last = line.at(-1)!;
      assert.ok(Math.abs(last.matrix[4] + last.advanceWidth - 216.1) < (index === 0 ? 0.08 * line.filter(g => g.unicode === " ").length : 0) + 0.01);
    }
  });
  for (const alignment of ["both", "distribute"]) it(`preserves NBSP word ownership and ignores foreign compatibility settings (${route}, ${alignment})`, async () => {
    const lines = await convert(document(118.5, 15, alignment, sentence.replace("four five", "four\u00a0five")), route);
    assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")), ["One two three", "four\u00a0five six seven", "eight nine ten."]);
    const control = await convert(document(120, 15, alignment, sentence, "urn:foreign"), route);
    assert.deepEqual(control.map(line => line.map(g => g.unicode).join("")), ["One two three four", "five six seven eight", "nine ten."]);
  });
}
for (const route of ["bytes", "file"] as const) for (const alignment of ["both", "distribute"]) it(`shares modern justified fitting through ${route} (${alignment})`, async () => {
  const lines = await convert(document(120, 15, alignment), route);
  assert.deepEqual(lines.map(line => line.map(g => g.unicode).join("")), ["One two three four five", "six seven eight nine", "ten."]);
});

for (const route of ["file", "command"] as const) for (const alignment of ["both", "distribute"]) for (const failure of ["storage limit", "output limit", "cancel publication"] as const)
it(`keeps justified source, sentinel and storage on ${failure} (${route}, ${alignment})`, async () => {
  const input = failure === "storage limit" ? createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(document(120, 15, alignment))), "padding.bin": new Uint8Array(9 * 1024 * 1024)}) : document(120, 15, alignment);
  const fs = createMemoryFuseFileSystem(), saved = Uint8Array.of(1, 2, 3), controller = new AbortController();
  let writes = 0;
  const stopped = new Error("cancelled"), scratch = new Set<unknown>();
  const create = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs), write = fs.write!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...args) => {const entry = await create(...args); scratch.add(entry.fh); return entry;};
    fs.release = async (...args) => {scratch.delete(args[1]); return release(...args);};
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384);
        if (++writes === 8 && failure === "storage limit") throw stopped;
      }
      return write(...args);
    };
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io}) :
      createSofficeCommand({limits}).execute({fs, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}),
    failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
