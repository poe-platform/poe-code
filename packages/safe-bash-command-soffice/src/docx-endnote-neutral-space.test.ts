import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createQuotaFuseFileSystem } from "@poe-code/safe-fs/fs/quota";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-endnote-neutral-space/reference.json" with {type: "json"};

async function convert(input: Uint8Array, mode: "command" | "sync" | "async" | "file", failure?: "output limit" | "cancellation" | "cancel publication") {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  try {
    for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"], controller = new AbortController();
    if (failure === "cancellation") controller.abort();
    const publish = fs.publish!;
    let published = false;
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        assert.ok(bytes.length <= 16384, "bounded publication chunks");
        published = true;
        if (failure === "cancel publication") controller.abort();
        yield bytes;
      }
    })(), options);
    let stderr = "";
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const limits = failure === "output limit" ? {maxOutputBytes: 1} : {};
    const execute = async () => mode === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...streams}) : createSofficeCommand({limits}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), ...streams
    });
    if (failure) await assert.rejects(execute, failure === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    else {
      const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
        : await execute();
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    }
    if (failure === "cancel publication" || !failure && (mode === "command" || mode === "file")) assert.ok(published);
    assert.deepEqual(mode === "sync" || mode === "async" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = mode === "sync" || mode === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (failure) { assert.deepEqual(output, previous); return; }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); await backing.destroy(); }
}

// Baselines and separators recorded from @matbee/libreoffice-converter 2.7.2,
// LibreOfficeDev 24.8.8.0.0. Preserve the existing glyph text, order, faces,
// sizes and horizontal positions independently of the corrected line boxes.
for (const mode of ["command", "sync"] as const) for (const [name, expected] of Object.entries(reference))
it(`${mode} retains neutral-space line metrics: ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-endnote-neutral-space/${name}.docx`, import.meta.url)));
  const pdf = (await convert(input, mode))!;
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.length, expected.glyphs.length);
  display.glyphs.forEach((glyph, index) => {
    const [text, font, size, x, line] = expected.glyphs[index]!;
    assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize], [text, font, size]);
    assert.ok(Math.abs(glyph.matrix[4] - Number(x) - (Number(line) < 3 ? 0.1 : 0)) < 0.05, `glyph ${index} x`);
    const top = 792 - glyph.baselineY, baseline = expected.baselines[Number(line)]!;
    assert.ok(Math.abs(top - baseline) < 0.06, `glyph ${index}: baseline ${top} vs ${baseline}`);
  });
  if (expected.separator) {
    const points = display.paths.filter(path => path.fillColor).flatMap(path => path.segments).flatMap(segment =>
      segment.kind === "rect" ? [{x: segment.x, y: segment.y}, {x: segment.x + segment.width, y: segment.y + segment.height}]
        : segment.kind === "move" || segment.kind === "line" ? [segment] : []);
    const rect = [Math.min(...points.map(p => p.x)), 792 - Math.max(...points.map(p => p.y)), Math.max(...points.map(p => p.x)), 792 - Math.min(...points.map(p => p.y))];
    rect.forEach((value, index) => assert.ok(Math.abs(value - expected.separator![index]!) < 0.06));
  }
});

for (const mode of ["async", "file"] as const) for (const language of ["hebrew", "arabic"])
it(`${mode} retains accumulated ${language} endnote spacing`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-endnote-neutral-space/note-lineband-next-endnote-${language}.docx`, import.meta.url)));
  const pdf = (await convert(input, mode))!;
  assert.equal(pdf.pageCount, 1);
  const baselines = [...new Set(pdf.getPage(0).evaluateDisplayList().glyphs.map(g => Number((792 - g.baselineY).toFixed(2))))].sort((a, b) => a - b);
  assert.deepEqual(baselines, [78.5, 83.25, 109.1, 136.7, 162.8, 188.9, 215, 241.1]);
});

for (const mode of ["command", "file"] as const) for (const failure of ["output limit", "cancellation", "cancel publication"] as const)
it(`preserves source and prior output on endnote ${failure} (${mode})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/docx-endnote-neutral-space/note-lineband-next-endnote-hebrew.docx", import.meta.url)));
  await convert(input, mode, failure);
});

// The visible 13.85pt box plus the fallback font's 2.25pt auto leading
// advances 16.1pt per line. The paragraph adds its authored 10pt spacing.
for (const mode of ["command", "sync"] as const) for (const name of ["wrapped", "break"] as const)
it(`${mode} retains fallback leading across ${name} endnote lines`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-endnote-neutral-space/${name}.docx`, import.meta.url)));
  const pdf = (await convert(input, mode))!;
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.baselineY < 660);
  const baselines = [...new Set(glyphs.map(g => Number((792 - g.baselineY).toFixed(2))))];
  assert.deepEqual(baselines, name === "wrapped" ? [136.7, 152.8, 168.9, 195] : [136.7, 152.8, 168.9, 185, 211.1]);
  assert.equal(glyphs.map(g => g.unicode).join(""), name === "wrapped"
    ? "iBefore אבג After Before אבגAfter Before אבג AfterBefore אבג AfterSecond paragraph"
    : "iBefore אבג AfterBefore אבג AfterBefore אבג AfterBefore אבג AfterSecond paragraph");
  const fallback = glyphs.filter(g => g.fontName === "NotoSans-Regular");
  assert.ok(fallback.length > 0);
  assert.ok(fallback.every(g => g.unicode === " " && g.fontSize === 11));
});

for (const mode of ["command", "sync"] as const) for (const name of ["boundary", "boundary-no-leading-space"] as const)
it(`${mode} reserves accumulated endnote leading at the page ${name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-endnote-neutral-space/${name}.docx`, import.meta.url)));
  const pdf = (await convert(input, mode))!;
  // 243.3pt of usable page depth fits the control's 240.3pt baseline plus
  // 2.55pt descent, but not the fallback case's 241.1pt baseline plus descent.
  assert.equal(pdf.pageCount, name === "boundary" ? 2 : 1);
  const last = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs;
  assert.equal(last.slice(-16).map(g => g.unicode).join(""), "Second paragraph");
  assert.ok(Math.abs(315.3 - last.at(-1)!.baselineY - (name === "boundary" ? 83.25 : 240.3)) < 0.06);
  if (name === "boundary") assert.equal(last.length, 16);
});
