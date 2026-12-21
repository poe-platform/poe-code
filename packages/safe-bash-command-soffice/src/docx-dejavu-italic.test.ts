import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {test} from "node:test";
import {PdfDocument, type PdfPathSegment} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-dejavu-italic/${name}`, import.meta.url)));
const glyphs = (bytes: Uint8Array) => {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, 1);
  return pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
};
function close(actual: number, expected: number, label: string, tolerance = 0.025) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: ${actual}, expected ${expected}`);
}
// Actual @matbee/libreoffice-converter 2.7.2 WASM PDFs, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0,
// core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. No native oracle in tests.
function appearance(bytes: Uint8Array, reference: Uint8Array) {
  const actual = glyphs(bytes), expected = glyphs(reference);
  assert.equal(actual.length, expected.length);
  for (const [i, glyph] of actual.entries()) {
    const control = expected[i]!;
    assert.equal(glyph.unicode, control.unicode);
    assert.equal(glyph.fontName.split("+").at(-1), control.fontName.split("+").at(-1));
    assert.equal(glyph.fontSize, control.fontSize);
    assert.equal(glyph.matrix[2], 0, "real oblique face, without synthetic shear");
    close(glyph.advanceWidth, control.advanceWidth, "advance");
    // Writer rounds each advance to thousandths of an em; the upright long
    // control has the same sub-point accumulation across each wrapped line.
    // Compare the pre-offset advance control; the text-device origin is tested separately.
    close(glyph.matrix[4] - 0.1, control.matrix[4], "horizontal origin", expected.length > 9 ? 0.55 : 0.15);
    close(glyph.matrix[5], control.matrix[5], "baseline", 0.051);
    assert.ok(glyph.outline?.segments.length);
    assert.ok(control.outline?.segments.length);
    assert.equal(glyph.outline.segments.length, control.outline.segments.length);
    for (const [j, segment] of glyph.outline.segments.entries()) {
      const other: PdfPathSegment = control.outline.segments[j]!;
      assert.deepEqual(Object.keys(segment), Object.keys(other));
      for (const [key, value] of Object.entries(segment)) {
        const expectedValue: unknown = Reflect.get(other, key);
        if (typeof value !== "number" || typeof expectedValue !== "number") assert.equal(value, expectedValue);
        else {
          const shift = key.startsWith("x") ? glyph.matrix[4] - control.matrix[4] : key.startsWith("y") ? glyph.matrix[5] - control.matrix[5] : 0;
          close(value - shift, expectedValue, `outline ${j} ${key}`, 0.000001);
        }
      }
    }
  }
}

for (const route of ["command", "file", "async", "sync"] as const) test(`DejaVu body faces match WASM through ${route}`, async () => {
  for (const name of route === "command" || route === "sync" ? ["regular", "bold", "italic", "bolditalic", "long", "long-italic", "long-bolditalic"] : ["italic", "bolditalic"]) {
    const input = await fixture(`${name}.docx`), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
      const result = route === "command" ? await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io})
        : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
          : route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      appearance(route === "command" || route === "file" ? await readFuseFile(fs, "/input.pdf") : files.get("/input.pdf")!, await fixture(`${name}-wasm.pdf`));
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(files.get("/input.docx"), original);
    } finally {await fs.destroy();}
  }
});

for (const convert of [runSofficeCliSync, runSofficeCli]) test(`DejaVu inherited italic and explicit false through ${convert.name}`, async () => {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", encode = new TextEncoder();
  for (const bold of [false, true]) for (const reset of [false, true]) {
    const input = createStoredZipArchive({
      "word/styles.xml": encode.encode(`<w:styles xmlns:w="${ns}"><w:style w:type="character" w:styleId="Base"><w:name w:val="Base"/><w:rPr><w:rFonts w:ascii="DejaVu Sans" w:hAnsi="DejaVu Sans"/><w:i/>${bold ? "<w:b/>" : ""}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style></w:styles>`),
      "word/document.xml": encode.encode(`<w:document xmlns:w="${ns}"><w:body><w:p><w:r><w:rPr><w:rStyle w:val="Child"/><w:sz w:val="24"/>${reset ? '<w:i w:val="false"/>' : ""}</w:rPr><w:t>HH ii MW 123</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`)
    });
    const original = input.slice(), files = new Map([["/input.docx", input]]), result = await convert(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    appearance(files.get("/input.pdf")!, await fixture(`${reset ? bold ? "bold" : "regular" : bold ? "bolditalic" : "italic"}-wasm.pdf`));
    assert.deepEqual(files.get("/input.docx"), original);
  }
});

for (const route of ["command", "file"] as const) for (const failure of ["output limit", "cancel publication"] as const) test(`DejaVu oblique ${route} preserves source, output and storage on ${failure}`, async () => {
  const input = await fixture("bolditalic.docx"), original = input.slice(), fs = createMemoryFuseFileSystem(), saved = new TextEncoder().encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    const controller = new AbortController(), cancelled = new Error("cancel oblique publication");
    const scratch = new Set<unknown>(); let created = 0, closed = 0;
    const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), publish = fs.publish!.bind(fs);
    fs.createAnonymous = async (...args) => {const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry;};
    fs.release = async (...args) => {if (scratch.delete(args[1])) closed++; return release(...args);};
    if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => {
      const source = (async function* () {for await (const bytes of chunks) {controller.abort(cancelled); yield bytes;}})();
      return publish(parent, name, source, options);
    };
    const options = failure === "output limit" ? {limits: {maxOutputBytes: 1000}} : {};
    const io = {signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, ...options, ...io}) : createSofficeCommand(options).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource(""), ...io
    }), failure === "output limit" ? /limit/i : (error: unknown) => error === cancelled);
    assert.equal(closed, created); assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  } finally {await fs.destroy();}
});
