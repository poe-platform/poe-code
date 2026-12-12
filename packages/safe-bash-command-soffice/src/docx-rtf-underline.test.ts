import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { docxMetadata } from "./docx-parts.js";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

for (const route of ["command", "file"] as const) it(`preserves editable double and single DOCX underlines with a plain reset (${route})`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, text]) => [name, encode(text)])),
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>
      <w:r><w:t>Plain</w:t></w:r>
      <w:r><w:rPr><w:u w:val="double"/></w:rPr><w:t>Double</w:t></w:r>
      <w:r><w:rPr><w:u w:val="none"/></w:rPr><w:t>Reset</w:t></w:r>
      <w:r><w:rPr><w:u w:val="single"/></w:rPr><w:t>Single</w:t></w:r>
      <w:r><w:t>Plain</w:t></w:r>
    </w:p></w:body></w:document>`)
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"];
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  const rtf = new TextDecoder().decode(await readFuseFile(fs, "/output/input.rtf"));
  // Each group's closing brace restores plain formatting before the next run.
  assert.ok(rtf.includes(String.raw`Plain{\cf0\kerning0\uldb Double}Reset{\cf0\kerning0\ul Single}Plain`), rtf);
});
