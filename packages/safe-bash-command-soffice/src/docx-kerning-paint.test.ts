import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-kerning-paint/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM glyph origins.
// Wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0; no native reference tool runs in tests.
const source = await readFile(new URL("./fixtures/docx-kerning-paint/body.docx", import.meta.url));
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(source);
  const xml = new TextDecoder().decode(entries.get("word/document.xml"))
    .replaceAll('="Arial"', `="${sample.font}"`)
    .replaceAll('w:val="18"', `w:val="${sample.size * 2}"`)
    .replace('<w:kern w:val="0"/>', `<w:kern w:val="${sample.kern}"/>`)
    .replace('>AVAVAV<', `>${sample.text}<`);
  entries.set("word/document.xml", new TextEncoder().encode(xml));
  return createStoredZipArchive(Object.fromEntries(entries));
}

async function convert(input: Uint8Array, route: "command" | "sync" | "file" | "async") {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.getPage(0).width, 612);
    assert.equal(pdf.getPage(0).height, 792);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

// The two painters each run the matrix once; async/file share the command painter.
for (const route of ["sync", "command", "async", "file"] as const)
for (const sample of reference)
if (route === "sync" || route === "command" || sample.font === "Arial" && sample.size === 12 && sample.text === "AVAVAV")
it(`quantizes body kerning: ${sample.font} ${sample.size} ${sample.text} ${sample.kern} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected[0]);
    assert.equal(glyph.fontName, expected[1]);
    assert.equal(glyph.fontSize, sample.size);
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], [0, 0, 0]);
    const origin = expected[4] as number[];
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.0001);
  }
});
