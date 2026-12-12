import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

for (const route of ["command", "file", "sync", "async"] as const) {
  async function convert(inputs: Map<string, Uint8Array>) {
    const fs = createMemoryFuseFileSystem(), files = new Map(inputs);
    for (const [name, bytes] of inputs) await writeFuseFile(fs, name, bytes);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", ...inputs.keys()];
    let diagnostic = "";
    const stdout = { async write() {} }, stderr = { async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); } };
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, { filesystem: fs, stdout, stderr })
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    const outputs: PdfDocument[] = [];
    for (const [name, bytes] of inputs) {
      assert.deepEqual(files.get(name), bytes);
      assert.deepEqual(await readFuseFile(fs, name), bytes);
      const output = `/output${name.slice(0, name.lastIndexOf("."))}.pdf`;
      outputs.push(PdfDocument.load(route === "sync" || route === "async" ? files.get(output)! : await readFuseFile(fs, output)));
    }
    await fs.destroy();
    return outputs;
  }

  for (const blankLines of [0, 1, 3]) test(`TXT keeps ${blankLines} blank lines without paragraph gaps (${route})`, async () => {
    const input = new TextEncoder().encode(`Alpha${"\n".repeat(blankLines + 1)}Beta\n`);
    const [pdf] = await convert(new Map([["/input.txt", input]]));
    const glyphs = pdf!.getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(glyph => glyph.unicode).join(""), "AlphaBeta");
    assert.ok(glyphs.every(glyph => glyph.fontSize === 10 && glyph.fontName === "LiberationMono"));
    const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
    assert.equal(baselines.length, 2);
    // LibreOffice WASM 24.8.8 uses the natural 10pt monospace advance.
    assert.ok(Math.abs(baselines[0]! - baselines[1]! - 11.35 * (blankLines + 1)) < 0.01, String(baselines));
  });

  for (const [count, pageCount] of [[50, 1], [110, 2]]) test(`TXT pagination has no accumulated paragraph gap (${route}, ${count} lines)`, async () => {
    const lines = Array.from({ length: count! }, (_, index) => `Line ${index + 1}`);
    const input = new TextEncoder().encode(lines.join("\n") + "\n");
    const [pdf] = await convert(new Map([["/input.txt", input]]));
    const pages = pdf!.extractPages({ mode: "raw" });
    assert.equal(pages.length, pageCount);
    assert.deepEqual(pages.flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text.trim()))), lines);
  });

  test(`TXT spacing stays separate from Markdown, HTML, DOCX and RTF (${route})`, async () => {
    const encoder = new TextEncoder();
    const inputs = new Map([
      ["/first.txt", encoder.encode("Alpha\nBeta\n")],
      ["/markdown.md", encoder.encode("Alpha\nBeta\n")],
      ["/html.html", encoder.encode("<p>Alpha</p><p>Beta</p>")],
      ["/docx.docx", createStoredZipArchive({ "word/document.xml": encoder.encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:t>Beta</w:t></w:r></w:p></w:body></w:document>') })],
      ["/rtf.rtf", encoder.encode(String.raw`{\rtf1 Alpha\par Beta}`)],
      ["/last.txt", encoder.encode("Alpha\nBeta\n")]
    ]);
    const expected = [11.35, 17.65, 30, 17.65, 13.8, 11.35];
    for (const [index, pdf] of (await convert(inputs)).entries()) {
      const baselines = [...new Set(pdf.getPage(0).evaluateDisplayList().glyphs.map(glyph => glyph.baselineY))];
      assert.equal(baselines.length, 2);
      assert.ok(Math.abs(baselines[0]! - baselines[1]! - expected[index]!) < 0.01, `${[...inputs.keys()][index]}: ${baselines}`);
    }
  });
}
