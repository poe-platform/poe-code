import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxEmbeddedFont} from "./docx-pdf-font.js";
import reference from "./fixtures/docx-dejavu-family/wasm-metrics.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: keyof typeof reference) => new Uint8Array(await readFile(new URL(`./fixtures/docx-dejavu-family/${name}.docx`, import.meta.url)));
function close(actual: number, expected: number, label: string, tolerance = 0.025) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}
// Recorded from actual @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No native oracle at test time.
function appearance(bytes: Uint8Array, name: keyof typeof reference) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  const text = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(p => p.blocks.flatMap(b => b.lines.map(l => l.text))).join("\n");
  assert.equal(text.trim(), "HH ii MW 123");
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.length, reference[name].length);
  for (const [i, glyph] of glyphs.entries()) {
    const expected = reference[name][i]!;
    assert.equal(glyph.unicode, expected.text);
    assert.ok(glyph.fontName.endsWith(expected.font), `${name}: ${glyph.fontName}`);
    assert.equal(glyph.fontSize, expected.size);
    close(glyph.advanceWidth, expected.advance, `${name}: advance`);
    // Keep the existing advance residual separate from the text-device origin.
    close(glyph.matrix[4] - 0.1, expected.x, `${name}: horizontal origin`, 0.15);
    close(glyph.matrix[5], expected.y, `${name}: baseline`, 0.051);
    assert.ok(glyph.outline, "the requested font's real outlines are embedded");
    const xs: number[] = [], ys: number[] = [];
    for (const segment of glyph.outline.segments) for (const [key, value] of Object.entries(segment))
      if (typeof value === "number") (key.startsWith("x") ? xs : ys).push(value);
    const bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    for (let k = 0; k < 4; k++) close(bounds[k]! - glyph.matrix[4 + k % 2]!, expected.bounds[k]!, `${name}: outline edge ${k}`);
  }
}

for (const route of ["command", "file", "async", "sync"] as const) test(`DejaVu Sans family and Arial override match WASM through ${route}`, async () => {
  for (const name of Object.keys(reference) as (keyof typeof reference)[]) {
    const input = await fixture(name), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      appearance(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, name);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(files.get("/input.docx"), original);
    } finally {await fs.destroy();}
  }
});

for (const failure of ["output limit", "cancel publication"] as const) test(`DejaVu Sans preserves source, output and scratch storage on ${failure}`, async () => {
  const input = await fixture("direct"), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    const controller = new AbortController(), cancelled = new Error("cancel DejaVu publication");
    const scratch = new Set<unknown>(); let created = 0, closed = 0;
    const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
    fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
    if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => {
      const source = (async function* () {for await (const bytes of chunks) {controller.abort(cancelled); yield bytes;}})();
      return publish(parent, name, source, options);
    };
    await assert.rejects(async () => createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
    assert.equal(closed, created); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

for (const convert of [runSofficeCliSync, runSofficeCli]) test(`inherited DejaVu sizes control line height through ${convert.name}`, async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", encode = new TextEncoder();
  const input = createStoredZipArchive({
    "word/styles.xml": encode.encode(`<w:styles xmlns:w="${ns}"><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:rFonts w:ascii="DejaVu Sans" w:hAnsi="DejaVu Sans"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`),
    "word/document.xml": encode.encode(`<w:document xmlns:w="${ns}"><w:body>${[8, 12, 24].map(size => `<w:p><w:r><w:rPr><w:rStyle w:val="Child"/><w:sz w:val="${size * 2}"/></w:rPr><w:t>HH ii MW 123</w:t><w:br/><w:t>HH ii MW 123</w:t></w:r></w:p>`).join("")}</w:body></w:document>`)
  });
  const original = input.slice(), files = new Map([["/input.docx", input]]), result = await convert(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.length, 54);
  for (const [i, name] of (["small", "direct", "large"] as const).entries()) {
    const lines = glyphs.slice(i * 18, (i + 1) * 18);
    // Bundled DejaVu hhea ascent 1901, descent -483, zero leading at 2048 UPM,
    // rounded on Writer's 8640dpi device and then to twips.
    close(lines[0]!.baselineY - lines[9]!.baselineY, [9.3, 14, 27.95][i]!, "selected-face line pitch", 0.001);
    for (const [j, glyph] of lines.entries()) {
      assert.ok(glyph.fontName.endsWith("DejaVuSans"));
      assert.equal(glyph.fontSize, reference[name][j % 9]!.size);
      close(glyph.advanceWidth, reference[name][j % 9]!.advance, "inherited size advance");
    }
  }
  assert.deepEqual(files.get("/input.docx"), original);
  assert.equal(docxEmbeddedFont("Regular", "DejaVu Sans"), docxEmbeddedFont("Unicode"), "reuse the bounded, already-decoded face");
});
