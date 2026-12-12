import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

async function convert(input: Uint8Array, route: "command" | "file", format = "pdf") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const args = ["--headless", "--convert-to", format, "/input.odt"];
    let diagnostic = "";
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return await readFuseFile(fs, `/input.${format}`);
  } finally { await fs.destroy(); }
}

const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/odt-list-format-${name}.odt`, import.meta.url)));
for (const route of ["command", "file"] as const) {
  for (const [name, labels] of [["alphabet", ["d", "e"]], ["decimal", ["4", "5"]]] as const) {
    it(`matches recorded WASM ${name} labels and placement (${route})`, async () => {
      const page = PdfDocument.load(await convert(await fixture(name), route)).getPage(0);
      const glyphs = page.evaluateDisplayList().glyphs;
      // LibreOffice WASM 24.8.8, @matbee/libreoffice-converter 2.7.2:
      // labels start at x=54.1pt, paragraphs at x=72.1pt on the same baseline.
      assert.equal(glyphs.map(g => g.unicode).join(""), `${labels[0]}.Alpha item${labels[1]}.Beta item`);
      for (const index of [0, 12]) {
        assert.ok(Math.abs(glyphs[index]!.matrix[4] - 54.1) < 0.2);
        assert.ok(Math.abs(glyphs[index + 2]!.matrix[4] - 72.1) < 0.2);
        assert.equal(glyphs[index]!.baselineY, glyphs[index + 2]!.baselineY);
      }
    });
  }
  for (const named of [false, true]) it(`keeps alphabetic rollover, restarts, suffix and paragraph indentation (${route}, named=${named})`, async () => {
    const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
    const rule = '<text:list-style style:name="L"><text:list-level-style-number text:level="1" style:num-format="a" style:num-prefix="(" style:num-suffix=")" text:start-value="26"><style:list-level-properties text:space-before="0pt" text:min-label-width="36pt"/></text:list-level-style-number></text:list-style>';
    const list = '<text:list text:style-name="L"><text:list-header><text:p>Header</text:p></text:list-header><text:list-item><text:p>First</text:p><text:p>Continuation</text:p></text:list-item><text:list-item><text:p>Second</text:p></text:list-item><text:list-item text:start-value="4"><text:p>Restart</text:p></text:list-item><text:list-item><text:p>Next</text:p></text:list-item></text:list>';
    const encode = (text: string) => new TextEncoder().encode(text);
    const input = createStoredZipArchive({
      "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${named ? "" : rule}</office:automatic-styles><office:body><office:text>${list}${list}<text:p>End</text:p></office:text></office:body></office:document-content>`),
      ...(named ? {"styles.xml": encode(`<office:document-styles ${ns}><office:styles>${rule}</office:styles></office:document-styles>`)} : {})
    });
    const glyphs = PdfDocument.load(await convert(input, route)).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), "Header(z)FirstContinuation(aa)Second(d)Restart(e)Next".repeat(2) + "End");
    for (const letter of ["F", "C", "S", "R", "N"]) assert.equal(glyphs.find(g => g.unicode === letter)!.matrix[4], 90);
  });
  it(`retains alphabetic definitions in editable exports (${route})`, async () => {
    const input = await fixture("alphabet");
    const parts = readZipArchiveEntries(await convert(input, route, "docx"));
    const numbering = new TextDecoder().decode(parts.get("word/numbering.xml"));
    assert.ok(numbering.includes('<w:numFmt w:val="lowerLetter"/>'), numbering);
    assert.ok(numbering.includes('<w:start w:val="4"/>'));
    const rtf = new TextDecoder().decode(await convert(input, route, "rtf"));
    assert.ok(rtf.includes("\\levelnfc4\\leveljc0\\levelstartat4"));
    assert.ok(rtf.includes("d.\\tab") && rtf.includes("e.\\tab"), rtf);
  });
}

for (const mode of ["cancel", "output-limit"] as const) it(`preserves alphabetic source and previous PDF on ${mode}`, async () => {
  const input = await fixture("alphabet"), previous = new TextEncoder().encode("previous PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.odt"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (mode === "cancel") controller.abort(); }}, stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});
