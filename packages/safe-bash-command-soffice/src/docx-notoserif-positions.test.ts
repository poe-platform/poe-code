import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import reference from "./fixtures/docx-notoserif-positions/reference.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The original DOCX controls
// cover both family names, three sizes and four faces, including controls
// whose native advances need no paint adjustment. Pixel digests
// record full-page RGB renders at 144/288 DPI for ad-hoc verification.
for (const route of ["sync", "file", "async", "command"] as const)
for (const sample of reference)
if (route === "sync" || route === "file" || sample.size === 12 && sample.style === "italic")
it(`matches untracked ${sample.family} ${sample.size}pt ${sample.style} glyph positions (${route})`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-notoserif-positions/${sample.id}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/output/input.pdf")! : await readFuseFile(fs, "/output/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text.repeat(3));
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName, sample.font);
      assert.equal(glyph.fontSize, sample.size);
      assert.ok(Math.abs(glyph.matrix[4] - sample.x[index % sample.text.length]!) < 0.0001,
        `glyph ${index}: X ${glyph.matrix[4]}, recorded ${sample.x[index % sample.text.length]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.baselines[Math.floor(index / sample.text.length)]!) < 0.0001);
    }
  } finally {await fs.destroy();}
});
