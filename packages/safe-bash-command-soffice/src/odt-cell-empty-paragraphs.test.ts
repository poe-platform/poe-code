import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOfficeDev 24.8.8.0.0.
// PyMuPDF extracted text, top-origin baseline and font size from the WASM PDFs.
const cases: {name: string; lines: [string, number, number][]}[] = JSON.parse(await readFile(
  new URL("./fixtures/odt-cell-empty-paragraphs/baselines.json", import.meta.url), "utf8"));
for (const route of ["command", "file"] as const) for (const {name, lines} of cases)
  it(`preserves empty cell paragraph metrics and following flow: ${name} (${route})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-cell-empty-paragraphs/${name}.odt`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.odt", input);
      const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.odt"];
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/output/input.pdf"));
      assert.equal(pdf.pageCount, 1);
      const page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
      assert.equal(glyphs.map(glyph => glyph.unicode).join(""), lines.map(([text]) => text).join(""));
      let offset = 0;
      for (const [text, baseline, size] of lines) {
        for (const glyph of glyphs.slice(offset, offset + text.length)) {
          assert.ok(Math.abs(page.height - glyph.baselineY - baseline) <= 0.06,
            `${text}: expected baseline ${baseline}, got ${page.height - glyph.baselineY}`);
          assert.equal(glyph.fontSize, size);
        }
        offset += text.length;
      }
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "output"]);
    } finally { await fs.destroy(); }
  });

for (const failure of ["input", "output", "cancel"] as const)
  it(`preserves empty cell paragraph source and destination on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new Uint8Array(await readFile(new URL("./fixtures/odt-cell-empty-paragraphs/blank-cell-adj-24-empty-paragraph.odt", import.meta.url)));
    const previous = new TextEncoder().encode("previous PDF");
    try {
      await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.pdf", previous);
      const reason = new Error("cancel empty cell paragraph conversion");
      const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
      await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--convert-to", "pdf", "/input.odt"]), signal: controller.signal, stdin: toByteSource(""),
        stdout: {async write() { if (failure === "cancel") controller.abort(reason); }}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
      assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
    } finally { await fs.destroy(); }
  });

for (const position of ["leading", "trailing", "consecutive", "only"] as const)
  for (const nested of [false, true]) it(`retains ${position} empty paragraphs with ${nested ? "nested span" : "inherited paragraph"} metrics`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      const outputs = [];
      for (const empty of [true, false]) {
        const content = empty ? "" : "<text:s/>";
        const blank = nested
          ? `<text:p text:style-name="Blank"><text:span text:style-name="Mono"><text:span>${content}</text:span></text:span></text:p>`
          : `<text:p text:style-name="Blank">${content}</text:p>`;
        const text = '<text:p text:style-name="Base">A</text:p>';
        const paragraphs = position === "leading" ? blank + text : position === "trailing" ? text + blank
          : position === "consecutive" ? text + blank + blank + text : blank;
        const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`<office:document-content xmlns:office="office" xmlns:text="text" xmlns:style="style" xmlns:fo="fo" xmlns:table="table">
<office:automatic-styles>
<style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="12pt"/></style:style>
<style:style style:name="Large" style:family="paragraph"><style:text-properties fo:font-family="Times New Roman" fo:font-size="24pt" fo:font-weight="bold" fo:font-style="italic"/></style:style>
<style:style style:name="Blank" style:family="paragraph" style:parent-style-name="Large"/>
<style:style style:name="Mono" style:family="text"><style:text-properties fo:font-family="Courier New" fo:font-size="18pt"/></style:style>
</office:automatic-styles><office:body><office:text><table:table><table:table-row><table:table-cell>${paragraphs}</table:table-cell></table:table-row>
<table:table-row><table:table-cell><text:p text:style-name="Base">Next</text:p></table:table-cell></table:table-row></table:table>
<text:p text:style-name="Base">After</text:p></office:text></office:body></office:document-content>`)});
        await writeFuseFile(fs, "/input.odt", input);
        const result = await runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {filesystem: fs,
          stdout: {async write() {}}, stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}});
        assert.equal(result.exitCode, 0);
        const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
        assert.equal(pdf.pageCount, 1);
        outputs.push(pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode !== " ")
          .map(glyph => [glyph.unicode, glyph.baselineY, glyph.fontSize]));
        assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
      }
      assert.deepEqual(outputs[0], outputs[1], "an empty paragraph retains the same line metrics as its explicitly spaced control");
    } finally { await fs.destroy(); }
  });
