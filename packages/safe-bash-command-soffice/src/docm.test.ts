import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync } from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/macro-container.docm", import.meta.url)));
const encode = (text: string) => new TextEncoder().encode(text);
const previous = encode("KEEP existing destination");
const macroType = "application/vnd.ms-word.document.macroEnabled.main+xml";
const documentType = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
const main = docxDocumentPrefix + "<w:p><w:r><w:t>DOCM marker</w:t></w:r></w:p>" + docxDocumentSuffix;
function archive(parts: Record<string, string> = {}) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...docxMetadata,
    "[Content_Types].xml": docxMetadata["[Content_Types].xml"].replace(documentType, macroType),
    "word/document.xml": main,
    ...parts
  }).map(([name, text]) => [name, encode(text)])));
}
// A VBA relationship and opaque payload must never be interpreted as document text or executed.
const withMacros = archive({
  "word/_rels/document.xml.rels": '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="vba" Type="http://schemas.microsoft.com/office/2006/relationships/vbaProject" Target="vbaProject.bin"/></Relationships>',
  "word/vbaProject.bin": 'Sub AutoOpen()\nMsgBox "MACRO PAYLOAD MUST STAY INERT"\nEnd Sub'
});

for (const route of ["command", "async", "sync"] as const) {
  async function convert(input: Uint8Array, extension: string, format: string) {
    const path = `/input.${extension}`, output = `/input.${format}`;
    const files = new Map([[path, input.slice()], [output, previous]]);
    const args = format === "cat" ? ["--cat", path] : ["--headless", "--convert-to", format, "--outdir", "/", path];
    if (route !== "command") {
      const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
      assert.deepEqual(files.get(path), input);
      if (result.exitCode) assert.deepEqual(files.get(output), previous);
      assert.equal(files.size, 2);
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
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [path.slice(1), output.slice(1)].sort());
    return {...result, stdout, stderr, output: bytes};
  }

  for (const [name, input] of [["docm", fixture], ["DoCm", fixture], ["docm", withMacros],
    ["docx", archive({"[Content_Types].xml": docxMetadata["[Content_Types].xml"]})],
    ["dotx", archive({"[Content_Types].xml": docxMetadata["[Content_Types].xml"].replace("document.main+xml", "template.main+xml")})]] as const)
    for (const format of ["pdf", "txt", "cat"]) it(`${route} converts ${name} ${input === withMacros ? "with inert macro data" : "document"} to ${format}`, async () => {
      const result = await convert(input, name, format);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      if (format === "pdf") {
        const pdf = PdfDocument.load(result.output);
        assert.equal(pdf.pageCount, 1);
        assert.equal(pdf.extractText().trim(), "DOCM marker");
      } else assert.equal(format === "cat" ? result.stdout : new TextDecoder("utf-8", {ignoreBOM: true}).decode(result.output), "\uFEFFDOCM marker\n");
    });

  for (const [kind, input] of [
    ["invalid ZIP", encode("not a ZIP")],
    ["missing main part", createStoredZipArchive({"[Content_Types].xml": encode(docxMetadata["[Content_Types].xml"].replace(documentType, macroType))})],
    ["malformed main part", archive({"word/document.xml": main.replace("</w:p>", "")})],
    ["wrong main root", archive({"word/document.xml": "<other/>"})],
    ["wrong main content type", archive({"[Content_Types].xml": docxMetadata["[Content_Types].xml"].replace(documentType, "application/xml")})],
    ["missing main content type", archive({"[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>'})],
    ["malformed content types", archive({"[Content_Types].xml": "<Types>"})]
  ] as const) for (const format of ["pdf", "txt", "cat"])
    it(`${route} rejects ${kind} in DOCM for ${format} atomically`, async () => {
      const result = await convert(input, "docm", format);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("Error:"), result.stderr);
      assert.equal(result.stdout, "");
    });

  for (const format of ["csv", "xlsx"])
    it(`${route} rejects spreadsheet export of DOCM without publishing archive bytes`, async () => {
      const result = await convert(fixture, "DoCm", format);
      assert.equal(result.exitCode, 1);
      assert.ok(result.stderr.includes("no export filter"), result.stderr);
    });
}

for (const failure of ["input limit", "output limit", "cancel", "publish"] as const)
  it(`preserves DOCM and existing PDF on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    await writeFuseFile(fs, "/input.docm", fixture);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error(`${failure} DOCM conversion`);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {
        if (failure === "publish") throw reason;
        controller.abort(reason); return fs.publish!(...args);
      }},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docm"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
      error => failure === "cancel" || failure === "publish" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docm"), fixture);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docm", "input.pdf"]);
  });
