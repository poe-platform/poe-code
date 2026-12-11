import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, createSofficeCommand, createLibreofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encoder = new TextEncoder();
const source = createStoredZipArchive({
  "word/document.xml": encoder.encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    ["Alpha overview", "Beta details", "Gamma conclusion"].map((text, index) => `<w:p>${index ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`).join("") +
    '</w:body></w:document>')
});
// Check both exporters through every public conversion route, including aliases.
for (const route of ["sync", "map", "file", "soffice", "libreoffice"] as const) {
  for (const [value, version] of [
    [15, "1.5"], ["15", "1.5"], [16, "1.6"], ["16", "1.6"],
    [17, "1.7"], ["17", "1.7"], [20, "2.0"], ["20", "2.0"],
    ["15junk", "1.7"], ["16.5", "1.7"], [16.5, "1.7"],
    ["", "1.7"], [null, "1.7"], [true, "1.7"], [[15], "1.7"]
  ] as const) it(`selects PDF ${version} for ${JSON.stringify(value)} (${route})`, async () => {
    const files = new Map([["/input.docx", source]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", source);
    const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({ PageRange: { type: "string", value: "2" }, SelectPdfVersion: { type: "long", value } })}`, "/input.docx"];
    let stderr = "";
    const io = { stdout: { async write() {} }, stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } } };
    const result = route === "sync" ? runSofficeCliSync(args, files)
      : route === "map" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...io })
      : await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({
        command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io
      });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const bytes = route === "sync" || route === "map" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.pageCount, 1);
    assert.equal(pdf.cos.version, version);
    assert.equal(pdf.extractText().trim(), "Beta details");
    assert.deepEqual(files.get("/input.docx"), source);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
  });
}
