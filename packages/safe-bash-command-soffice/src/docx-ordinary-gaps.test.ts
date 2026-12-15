import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-ordinary-gaps/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM glyph origins.
const source = await readFile(new URL("./fixtures/docx-ordinary-gaps/body.docx", import.meta.url));
function fixture(sample: typeof reference[number]) {
  const entries = readZipArchiveEntries(source);
  const xml = new TextDecoder().decode(entries.get("word/document.xml"))
    .replaceAll('="Arial"', `="${sample.family}"`)
    .replace('<w:sz w:val="16"/>', `<w:sz w:val="${sample.size * 2}"/>`)
    .replace('>Keep Alpha Beta<', `>${sample.text}<`);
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
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}

for (const route of ["sync", "async", "file", "command"] as const)
for (const sample of reference)
if (route === "sync" || route === "file" || sample.size === 8 && sample.text === "Keep Alpha Beta Alpha Beta Alpha Beta")
it(`retains ordinary-gap rounding: ${sample.family} ${sample.size} ${sample.text} (${route})`, async () => {
  const glyphs = await convert(fixture(sample), route);
  assert.equal(glyphs.length, sample.glyphs.length);
  for (const [index, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[index]!;
    assert.equal(glyph.unicode, expected[0]);
    assert.equal(glyph.fontName.split("+").at(-1), expected[1]);
    assert.equal(glyph.fontSize, sample.size);
    const origin = expected[3] as number[];
    assert.ok(Math.abs(glyph.matrix[4] - origin[0]!) < 0.0001, `glyph ${index}: ${glyph.matrix[4]}, expected ${origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - origin[1]!) < 0.0001);
  }
});

