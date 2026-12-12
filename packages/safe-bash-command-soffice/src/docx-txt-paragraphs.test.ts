import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

// Paragraph and page-break expectations use recorded LibreOffice WASM 24.8.8 outputs.
const cases = [
  ["two paragraphs", "<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:t>Beta</w:t></w:r></w:p>", "Alpha\nBeta\n"],
  // Recorded LibreOffice WASM page-break controls, including BOM in the assertion below.
  ["standalone page break", '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:r><w:t>Beta</w:t></w:r></w:p>', "Alpha\n\nBeta\n"],
  ["inline page break", '<w:p><w:r><w:t>Alpha</w:t><w:br w:type="page"/><w:t>Beta</w:t></w:r></w:p>', "Alpha\nBeta\n"],
  ["inline line break", '<w:p><w:r><w:t>Alpha</w:t><w:br/><w:t>Beta</w:t></w:r></w:p>', "Alpha\nBeta\n"],
  ["page break before", '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>Beta</w:t></w:r></w:p>', "Alpha\nBeta\n"],
  ["standalone line break", '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:br/></w:r></w:p><w:p><w:r><w:t>Beta</w:t></w:r></w:p>', "Alpha\n\n\nBeta\n"],
  ["empty middle", "<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Beta</w:t></w:r></w:p>", "Alpha\n\nBeta\n"],
  ["empty leading", "<w:p/><w:p><w:r><w:t>Alpha</w:t></w:r></w:p>", "\nAlpha\n"],
  ["empty trailing", "<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p/>", "Alpha\n\n"],
  ["consecutive empty", "<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p/><w:p></w:p><w:p><w:r><w:t/></w:r></w:p><w:p><w:r><w:t>Beta</w:t></w:r></w:p>", "Alpha\n\n\n\nBeta\n"],
  ["only empty paragraphs", "<w:p/><w:p/><w:p/>", "\n\n\n"],
  ["empty paragraph", "<w:p/>", "\n"],
  ["empty document", "", "\n"]
];
for (const route of ["command", "file"] as const) for (const [name, body, expected] of cases) {
  it(`preserves DOCX TXT paragraph boundaries: ${name} (${route})`, async () => {
    const fs = createMemoryFuseFileSystem();
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/input.docx"];
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); }};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/output/input.txt"), new TextEncoder().encode("\ufeff" + expected));
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    } finally { await fs.destroy(); }
  });
}
