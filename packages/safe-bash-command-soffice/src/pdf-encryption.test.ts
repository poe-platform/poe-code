import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createStoredZipArchive, createSofficeCommand, createLibreofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encoder = new TextEncoder();
const source = createStoredZipArchive({
  "word/document.xml": encoder.encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    ["Alpha overview", "Beta details", "Gamma conclusion"].map((text, index) => `<w:p>${index ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`).join("") +
    '</w:body></w:document>')
});
const password = "synthetic:open-password";
const selection = { PageRange: { type: "string", value: "2" }, SelectPdfVersion: { type: "long", value: 16 } };
const saved = encoder.encode("existing destination");

for (const route of ["sync", "map", "file", "soffice", "libreoffice"] as const) {
  it(`refuses PDF password export without publishing or leaking the password (${route})`, async () => {
    for (const filter of [
      { EncryptFile: { type: "boolean", value: true }, DocumentOpenPassword: { type: "string", value: password } },
      { EncryptFile: { type: "boolean", value: "true" }, DocumentOpenPassword: { type: "string", value: password }, ...selection },
      { EncryptFile: true, DocumentOpenPassword: password },
      { EncryptFile: false, DocumentOpenPassword: password },
      { EncryptFile: "true" },
      { EncryptFile: { type: "boolean", value: true } },
      { DocumentOpenPassword: { type: "string", value: password } },
      { DocumentOpenPassword: password, ...selection }
    ]) for (const existing of [false, true]) {
      const files = new Map([["/input.docx", source]]);
      if (existing) files.set("/input.pdf", saved);
      const before = new Map(files), fs = createMemoryFuseFileSystem();
      for (const [path, bytes] of files) await writeFuseFile(fs, path, bytes);
      const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(filter)}`, "--outdir", "/", "/input.docx"];
      let stdout = "", stderr = "";
      const io = {
        stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
      };
      const result = route === "sync" ? runSofficeCliSync(args, files)
        : route === "map" ? await runSofficeCli(args, files)
        : route === "file" ? await runSofficeFileCli(args, { filesystem: fs, ...io })
        : await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({
          command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io
        });
      const output = "stdout" in result ? result.stdout : stdout;
      const diagnostic = "stderr" in result ? result.stderr : stderr;
      assert.equal(result.exitCode, 1);
      assert.equal(output, "");
      assert.ok(diagnostic.includes("PDF password encryption") && diagnostic.includes("not supported"));
      assert.ok(diagnostic.includes("EncryptFile") && diagnostic.includes("DocumentOpenPassword"));
      assert.ok(!diagnostic.includes(password));
      assert.deepEqual(files, before);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [...before.keys()].map(path => path.slice(1)).sort());
      if (existing) assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    }
  });

  it(`keeps disabled encryption and page/version filters working (${route})`, async () => {
    for (const EncryptFile of [false, { type: "boolean", value: false }, { type: "boolean", value: "false" }]) {
      const files = new Map([["/input.docx", source]]), fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.docx", source);
      const args = ["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify({ EncryptFile, ...selection })}`, "/input.docx"];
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
      assert.equal(pdf.cos.version, "1.6");
      assert.equal(pdf.extractText().trim(), "Beta details");
      assert.deepEqual(files.get("/input.docx"), source);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    }
  });
}
