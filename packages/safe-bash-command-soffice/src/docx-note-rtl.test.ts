import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-note-rtl/wasm.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
function fixture(kind: string, script: string, control = false) {
  return new Uint8Array(readFileSync(new URL(control
    ? `./fixtures/docx-footnote-bidi/script-context-reduced-${kind}-${script}.docx`
    : `./fixtures/docx-note-rtl/note-rtl-reset-next-${kind}-${script}-false.docx`, import.meta.url)));
}
function rtl(input: Uint8Array, kind: string, property: string) {
  const entries = readZipArchiveEntries(input), name = `word/${kind}s.xml`;
  const xml = new TextDecoder().decode(entries.get(name));
  assert.ok(xml.includes('<w:rtl w:val="0"/>'));
  entries.set(name, new TextEncoder().encode(xml.replace('<w:rtl w:val="0"/>', property)));
  return createStoredZipArchive(Object.fromEntries(entries));
}
async function convert(input: Uint8Array, route: Route, rejected = false) {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    const error = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, rejected ? 1 : 0, error);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const bytes = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (rejected) {
      assert.ok(error.includes("content: rtl"), error);
      assert.deepEqual(bytes, previous);
      return;
    }
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0);
  } finally {await fs.destroy(); await backing.destroy();}
}

// Recorded LibreOffice WASM 24.8.8.0.0 (converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1). Disabled and omitted
// properties have identical complete reference records. Glyphs exclude the body;
// lam-alef Unicode entries sharing one origin and separator fill/stroke are joined.
for (const sample of recorded)
it(`keeps disabled RTL identical to omitted RTL in ${sample.script} ${sample.kind}`, async () => {
  const input = fixture(sample.kind, sample.script);
  const control = (await convert(fixture(sample.kind, sample.script, true), "command"))!;
  const expected = [...sample.glyphs].sort((a, b) => b.y - a.y || a.x - b.x);
  for (const value of ["0", "false", "off"]) {
    const page = (await convert(value === "0" ? input : rtl(input, sample.kind, `<w:rtl w:val="${value}"/>`), "command"))!;
    const display = page.evaluateDisplayList();
    assert.deepEqual(display, control.evaluateDisplayList(), "all glyphs, outlines, paths, images and labels stay unchanged");
    assert.deepEqual([page.width, page.height], sample.pageSize);
    assert.equal(display.images.length, sample.images);
    const actual = display.glyphs.slice(36).sort((a, b) => b.baselineY - a.baselineY || a.matrix[4] - b.matrix[4]);
    assert.equal(actual.map(g => g.unicode).join(""), expected.map(g => g.text).join(""));
    assert.equal(actual.length, expected.length);
    for (const [i, glyph] of actual.entries()) {
      const reference = expected[i]!;
      assert.equal(glyph.fontName.split("+").at(-1), reference.font);
      assert.equal(glyph.fontSize, reference.size);
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], reference.color);
      assert.ok(Math.abs(glyph.matrix[4] - reference.x) < 0.4, `${glyph.unicode} x ${glyph.matrix[4]} expected ${reference.x}`);
      // The omitted endnote control already differs from WASM by 0.5pt.
      assert.ok(Math.abs(glyph.baselineY - reference.y) < (sample.kind === "endnote" ? 0.55 : 0.15), `${glyph.unicode} y ${glyph.baselineY} expected ${reference.y}`);
      assert.ok(!glyph.unicode.trim() || glyph.outline?.segments.length);
    }
    assert.equal(display.paths.length, sample.paths.length);
    for (const [i, path] of display.paths.entries()) {
      const reference = sample.paths[i]!;
      const rect = path.segments[0]!;
      assert.equal(rect.kind, "rect");
      assert.equal(path.segments.length, 1);
      if (rect.kind === "rect") {
        assert.ok(Math.abs(rect.x - reference[0]!) < 0.15);
        assert.ok(Math.abs(rect.y - (page.height - reference[3]!)) < 0.15);
        assert.ok(Math.abs(rect.width - (reference[2]! - reference[0]!)) < 0.15);
        assert.ok(Math.abs(rect.height - (reference[3]! - reference[1]!)) < 0.15);
      }
      assert.deepEqual(path.fillColor, {r: 0, g: 0, b: 0});
      assert.deepEqual(path.strokeColor, {r: 0, g: 0, b: 0});
      assert.equal(path.strokeWidth, 0.1);
    }
  }
});

for (const route of ["file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
it(`preserves disabled RTL shaping and source bytes (${kind}, ${route})`, async () => {
  const page = (await convert(fixture(kind, "arabic"), route))!;
  const control = (await convert(fixture(kind, "arabic", true), route))!;
  assert.deepEqual(page.evaluateDisplayList(), control.evaluateDisplayList());
});

for (const kind of ["footnote", "endnote"] as const)
it(`rejects active, implicit and invalid RTL flags atomically (${kind})`, async () => {
  const input = fixture(kind, "hebrew");
  for (const value of [undefined, "1", "true", "on", "invalid"])
    await convert(rtl(input, kind, value === undefined ? "<w:rtl/>" : `<w:rtl w:val="${value}"/>`), "command", true);
});
for (const route of ["file", "async", "sync"] as const)
it(`retains rejection and atomic output for enabled RTL (${route})`, async () => {
  await convert(rtl(fixture("endnote", "arabic"), "endnote", "<w:rtl/>"), route, true);
});

for (const route of ["command", "file"] as const)
for (const failure of ["input limit", "output limit", "storage", "cancel publication"] as const)
for (const control of failure === "storage" ? [false, true] : [false])
it(`preserves ${control ? "omitted" : "disabled"} RTL source and existing output on ${failure} (${route})`, async () => {
  const input = fixture("footnote", "hebrew", control), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: failure === "storage" ? input.length + previous.length : 16 * 1024 * 1024, maxOpenFiles: 8});
  const controller = new AbortController(), cancelled = new Error("cancel note publication");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!; let intercepted = false, publicationStarted = false, publicationError: unknown;
    fs.publish = async (parent, name, chunks, options) => {
      publicationStarted = true;
      try {
        return await publish(parent, name, failure === "cancel publication" ? (async function* () {
          for await (const bytes of chunks) {intercepted = true; controller.abort(cancelled); yield bytes;}
        })() : chunks, options);
      } catch (error) {publicationError = error; throw error;}
    };
    const limits = failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {};
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "storage") {
      // Cache capacity determines whether quota is reached while preparing the
      // PDF (conversion diagnostic) or publishing it (propagated filesystem error).
      const result = await operation().catch(error => {
        assert.equal(publicationStarted, true);
        assert.equal(error, publicationError);
        assert.ok(error instanceof Error && "code" in error);
        assert.equal(error.code, "ENOSPC");
      });
      if (publicationStarted) {
        assert.ok(publicationError);
        assert.equal(result, undefined);
        assert.equal(diagnostic, "");
      } else {
        assert.equal(result?.exitCode, 1);
        assert.ok(diagnostic.includes("Filesystem quota exceeded"), diagnostic);
      }
    } else await assert.rejects(operation,
    (error: unknown) => failure === "cancel publication" ? error === cancelled
      : error instanceof Error && error.message === `${failure === "input limit" ? "Input" : "Output"} byte limit exceeded`);
    assert.equal(intercepted, failure === "cancel publication");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy(); await backing.destroy();}
});

it("keeps buffered disabled RTL source and output intact when cancelled", async () => {
  const input = fixture("endnote", "arabic"), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), controller = new AbortController(), stopped = new Error("stop conversion");
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort(stopped);
  await assert.rejects(conversion, error => error === stopped);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", previous]]));
});
