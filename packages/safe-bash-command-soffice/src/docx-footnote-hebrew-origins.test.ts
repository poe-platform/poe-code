import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import reference from "./fixtures/docx-footnote-hebrew-origins/metrics.json" with {type: "json"};

// Actual Matbee LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0. These four packages differ only in the note XML.
const source = new Uint8Array(await readFile(new URL("./fixtures/docx-footnote-hebrew-origins/note.docx", import.meta.url)));
for (const route of ["command", "sync"] as const)
for (const sample of reference.samples)
it(`matches every recorded mixed footnote origin: ${sample.name} (${route})`, async () => {
  const parts = readZipArchiveEntries(source);
  parts.set("word/footnotes.xml", new TextEncoder().encode(sample.xml));
  const input = createStoredZipArchive(Object.fromEntries(parts)), original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [612, 792]);
    assert.equal(display.paths.length, 1);
    const separator = display.paths[0]!, recordedSeparator = sample.paths[0]!;
    assert.deepEqual([separator.fillColor, separator.strokeColor, separator.strokeWidth],
      [recordedSeparator.fillColor, recordedSeparator.strokeColor, recordedSeparator.strokeWidth]);
    assert.equal(separator.segments.length, 1);
    const rect = separator.segments[0]!;
    assert.equal(rect.kind, "rect");
    if (rect.kind === "rect") {
      assert.deepEqual([rect.x, rect.width, rect.height], [90, 144, 0.5]);
      assert.ok(Math.abs(rect.y - recordedSeparator.segments[0]!.y!) < 1e-9);
    }
    const actual = [...display.glyphs].sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
    const expectedGlyphs = [...reference.body, ...sample.glyphs];
    assert.equal(actual.length, expectedGlyphs.length);
    for (const [index, glyph] of actual.entries()) {
      const expected = expectedGlyphs[index]!;
      assert.deepEqual([glyph.unicode, glyph.fontName.split("+").at(-1), glyph.fontSize], [expected.text, expected.font, expected.size]);
      assert.ok(Math.abs(glyph.matrix[4] - expected.x) < 1e-9, `${glyph.unicode} x=${glyph.matrix[4]}, expected ${expected.x}`);
      assert.ok(Math.abs(glyph.baselineY - expected.y) < 1e-9, `${glyph.unicode} y=${glyph.baselineY}, expected ${expected.y}`);
      if (glyph.unicode.trim()) assert.ok(glyph.outline?.segments.length);
    }
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(),
      route === "command" ? ["input.docx", "input.pdf"] : ["input.docx"]);
  } finally {await fs.destroy();}
});

for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`keeps the reduced mixed footnote input and prior output intact on ${failure}`, async () => {
  const input = source.slice(), previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), stopped = new Error("cancel publication");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!.bind(fs);
    let chunks = 0;
    fs.publish = async (parent, name, bytes, options) => publish(parent, name, (async function* () {
      for await (const chunk of bytes) {
        assert.ok(chunk.length <= 16384);
        chunks++;
        if (failure === "cancel publication") controller.abort(stopped);
        yield chunk;
      }
    })(), options);
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    await assert.rejects(async () => createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "cancel publication" ? (error: unknown) => error === stopped : /byte limit exceeded/);
    if (failure === "cancel publication") assert.ok(chunks > 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
