import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

// Apache POI, Apache-2.0: test-data/document/test.dotx at d0aa8ad5e18dbf1e08021267a460bc9ade83a971.
// Original Git blob: 0b74e393260dc486e03bde26daa4509302417396.
const template = new Uint8Array(readFileSync(new URL("./fixtures/word-template/test.dotx", import.meta.url)));
const encode = (text: string) => new TextEncoder().encode(text);
const document = createStoredZipArchive({
  ...Object.fromEntries(Object.entries(docxMetadata).map(([path, text]) => [path, encode(text)])),
  "word/document.xml": encode(docxDocumentPrefix + "<w:p><w:r><w:t>Test</w:t></w:r></w:p>" + docxDocumentSuffix)
});
const previous = encode("KEEP existing destination");

for (const route of ["command", "async", "sync"] as const) {
  async function convert(input: Uint8Array, name: string, format: string) {
    const path = `/input.${name}`, output = `/input.${format}`;
    const files = new Map([[path, input.slice()], [output, previous]]);
    const args = format === "cat" ? ["--cat", path] : ["--headless", "--convert-to", format, "--outdir", "/", path];
    if (route !== "command") {
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.deepEqual(files.get(path), input);
      if (result.exitCode) assert.deepEqual(files.get(output), previous);
      return {...result, output: files.get(output)!};
    }
    const fs = createMemoryFuseFileSystem();
    for (const [file, bytes] of files) await writeFuseFile(fs, file, bytes);
    let stdout = "", stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", ...createCommandArguments(args),
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write(bytes) { stdout += new TextDecoder("utf-8", {ignoreBOM: true}).decode(bytes); }},
      stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}
    });
    assert.deepEqual(await readFuseFile(fs, path), input);
    const bytes = await readFuseFile(fs, output);
    if (result.exitCode) assert.deepEqual(bytes, previous);
    return {...result, stdout, stderr, output: bytes};
  }

  for (const [name, input] of [["dotx", template], ["DoTx", template], ["docx", template], ["docx", document]] as const)
    for (const format of ["pdf", "txt", "cat", "html"]) it(`${route} reads ${name} as a Word package for ${format} (${input === template ? "template" : "document"})`, async () => {
      const result = await convert(input, name, format);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      if (format === "pdf") {
        const pdf = PdfDocument.load(result.output);
        assert.equal(pdf.pageCount, 1);
        assert.equal(pdf.extractText().trim(), "Test");
      } else if (format === "html") {
        const html = new TextDecoder().decode(result.output);
        assert.ok(html.includes("Test"));
        assert.ok(!html.includes("[Content_Types].xml"));
      } else {
        // The supplied template ends with an explicit empty paragraph.
        const expected = input === template ? "\uFEFFTest\n\n" : "\uFEFFTest\n";
        assert.equal(format === "cat" ? result.stdout : new TextDecoder("utf-8", {ignoreBOM: true}).decode(result.output), expected);
      }
    });

  for (const emptyParagraphs of [0, 1, 2])
    for (const name of ["docx", "dotx", "DoTx"])
      for (const format of ["txt", "cat"])
        it(`${route} preserves ${emptyParagraphs} trailing empty ${name} paragraphs in ${format}`, async () => {
          const input = createStoredZipArchive({
            ...Object.fromEntries(Object.entries(docxMetadata).map(([path, text]) => [path, encode(text)])),
            "word/document.xml": encode(docxDocumentPrefix + "<w:p><w:r><w:t>Test</w:t></w:r></w:p>" + "<w:p/>".repeat(emptyParagraphs) + docxDocumentSuffix)
          });
          const result = await convert(input, name, format);
          assert.equal(result.exitCode, 0, result.stderr);
          assert.equal(result.stderr, "");
          // Recorded LibreOffice bytes: BOM + Test + one LF per paragraph.
          assert.deepEqual(format === "cat" ? encode(result.stdout) : result.output,
            encode("\uFEFFTest" + "\n".repeat(emptyParagraphs + 1)));
          if (format === "cat") assert.deepEqual(result.output, previous);
        });

  const unsupported = createStoredZipArchive({"word/document.xml": encode(docxDocumentPrefix + '<w:p><w:r><w:rPr><w:color w:val="red"/></w:rPr><w:t>Test</w:t></w:r></w:p>' + docxDocumentSuffix)});
  for (const [kind, input] of [["invalid ZIP", encode("not a ZIP")], ["missing Word part", createStoredZipArchive({"unrelated.xml": encode("<other/>")})], ["unsupported formatting", unsupported]] as const)
    for (const format of kind === "unsupported formatting" ? ["pdf"] : ["pdf", "txt", "cat", "html", "docx"])
    it(`${route} rejects ${kind} in a template for ${format} without replacing output`, async () => {
      const result = await convert(input, "dotx", format);
      assert.equal(result.exitCode, 1, result.stderr);
      assert.ok(result.stderr.includes("Error:"), result.stderr);
      assert.equal(result.stdout, "");
    });

  for (const format of ["csv", "xlsx"])
    it(`${route} rejects spreadsheet export of a Word template`, async () => {
      const result = await convert(template, "DoTx", format);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("no export filter"), result.stderr);
    });
}

for (const failure of ["input limit", "output limit", "cancel"] as const)
  it(`preserves template and existing PDF on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    await writeFuseFile(fs, "/input.dotx", template);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel template conversion");
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
      ...createCommandArguments(["--convert-to", "pdf", "/input.dotx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.dotx"), template);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  });
