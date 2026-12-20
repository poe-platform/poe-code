import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync} from "./index.js";
import recorded from "./fixtures/odt-times-body/wasm.json" with {type: "json"};

// Recorded Matbee 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten. Four authored Times New Roman variants
// and Arial/Courier controls; ordinary body text with no footer or justification.
for (const route of ["command", "sync"] as const) for (const sample of recorded)
it(`paints authored ODT ${sample.name} body glyphs and advances (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-times-body/${sample.name}.odt`, import.meta.url)));
  const original = input.slice();
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.odt"), original);
    assert.deepEqual([...files.keys()], ["/input.odt", "/input.pdf"]);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.odt", "input.pdf"]);
      output = await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }
  const pdf = PdfDocument.load(output), page = pdf.getPage(0), display = page.evaluateDisplayList();
  assert.equal(pdf.pageCount, 1);
  assert.deepEqual([page.width, page.height], sample.page);
  assert.equal(display.paths.length, 0); assert.equal(display.images.length, 0);
  assert.equal(display.glyphs.map(g => g.unicode).join(""), sample.text);
  for (const [index, glyph] of display.glyphs.entries()) {
    assert.equal(glyph.fontName, sample.font);
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    assert.ok(Math.abs(glyph.baselineY - sample.y) < 0.001);
    assert.ok(Math.abs(glyph.matrix[4] - sample.x[index]!) < 0.001, `glyph ${index}: x=${glyph.matrix[4]}, expected ${sample.x[index]}`);
    assert.ok(Math.abs(glyph.advanceWidth - sample.widths[index]!) < 0.001);
    assert.ok(glyph.outline?.segments.length || glyph.unicode === " ");
    const outline = glyph.outline?.segments.map(segment => Object.fromEntries(Object.entries(segment).map(([key, value]) =>
      [key, typeof value === "number" ? Math.round((value - glyph.matrix[key.startsWith("x") ? 4 : 5]) * 1e6 + 1e-7) / 1e6 : value])));
    assert.equal(createHash("sha256").update(JSON.stringify(outline)).digest("hex"), (sample.outlines as Record<string, string>)[glyph.unicode]);
  }
});

for (const failure of ["input limit", "output limit", "cancellation"] as const)
it(`keeps authored serif source and previous PDF atomic on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-times-body/Times-New-Roman-normal.odt", import.meta.url)));
  const previous = new TextEncoder().encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error("cancel serif conversion");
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

it("keeps synchronous serif wrapping, page geometry, and generic font aliases on their existing layout", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-times-body/Times-New-Roman-normal.odt", import.meta.url)));
  const entries = readZipArchiveEntries(input), encoder = new TextEncoder(), decoder = new TextDecoder();
  const content = decoder.decode(entries.get("content.xml"));
  const lines: unknown[] = [];
  for (const family of ["Times New Roman", "Times-Roman", "serif"]) {
    const source = createStoredZipArchive({...Object.fromEntries(entries), "content.xml": encoder.encode(content
      .replace('fo:font-family="Times New Roman"', `fo:font-family="${family}"`)
      .replace("One two three. FOOTER marker.", "One two three. ".repeat(50)))});
    const files = new Map([["/input.odt", source]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", "/input.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const pdf = PdfDocument.load(files.get("/input.pdf")!), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1); assert.deepEqual([page.width, page.height], [612, 792]);
    assert.ok(glyphs.every(g => g.fontName === (family === "Times New Roman" ? "LiberationSerif" : "Times-Roman")));
    lines.push([...new Set(glyphs.map(g => g.baselineY))].map(y => {
      const line = glyphs.filter(g => g.baselineY === y);
      return {text: line.map(g => g.unicode).join(""), x: line[0]!.matrix[4], y};
    }));
    assert.deepEqual(files.get("/input.odt"), source);
  }
  assert.deepEqual(lines[0], lines[1]); assert.deepEqual(lines[1], lines[2]);
});
