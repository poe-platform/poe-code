import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-arial-paint/wasm.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2, LibreOfficeDev 24.8.8.0.0
// Emscripten: four Arial targets and four Courier New controls. The independent
// PDF outlines are normalized to glyph origins and size, rounded to 6 decimals.
// This covers these simple body runs, not general ODT font fidelity.
for (const sample of reference) it(`paints ODT ${sample.name} with recorded glyphs and page geometry`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-arial-paint/${sample.name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf")), page = pdf.getPage(0), display = page.evaluateDisplayList();
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], sample.page);
    assert.equal(display.paths.length, 0);
    assert.equal(display.images.length, 0);
    assert.equal(display.glyphs.map(g => g.unicode).join(""), sampleText);
    const glyphs = display.glyphs.filter(g => g.unicode !== " ");
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName, sample.font);
      assert.equal(glyph.fontSize, sample.size);
      assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.0005, `glyph ${index} x: ${glyph.matrix[4]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.y) < 0.0005);
    }
    const outlines = glyphs.map(g => g.outline?.segments.map(s => Object.fromEntries(Object.entries(s).map(([key, value]) =>
      [key, typeof value === "number" ? Number(((value - (key.startsWith("x") ? g.matrix[4] : g.baselineY)) / g.fontSize).toFixed(6)) : value]))));
    assert.equal(createHash("sha256").update(JSON.stringify(outlines)).digest("hex"), sample.outlineSha256);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const format of ["docx", "rtf"] as const) it(`keeps authored Arial editable in ODT-to-${format}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-arial-paint/Arial-24-bold.odt", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", format, "/input.odt"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    });
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, `/input.${format}`);
    const content = new TextDecoder().decode(format === "docx" ? readZipArchiveEntries(output).get("word/document.xml") : output);
    assert.ok(content.includes(format === "docx" ? 'w:ascii="Arial"' : "Arial;"));
    assert.ok(content.includes(format === "docx" ? 'w:sz w:val="48"' : "\\fs48"));
    assert.ok(content.includes(sampleText));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
  } finally {await fs.destroy();}
});
const sampleText = "BeforeAfter AVATAR MiWi 0123";

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps Arial source and existing PDF atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-arial-paint/Arial-12-normal.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel Arial conversion");
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(async () => createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 100} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}
    }), failure === "cancellation" ? error => error === reason : {message: failure === "input limit" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});
