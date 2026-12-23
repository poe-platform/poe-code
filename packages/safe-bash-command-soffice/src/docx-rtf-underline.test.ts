import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import {extractRtf} from "safe-bash-command-unrtf";
import { docxMetadata } from "./docx-parts.js";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";

it(`preserves editable double and single DOCX underlines with a plain reset (command)`, async () => {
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
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  const rtf = await readFuseFile(fs, "/output/input.rtf");
  // Each group's closing brace restores plain formatting before the next run.
  let underline = 0;
  const stack: number[] = [], characters: [string, number][] = [];
  for await (const token of extractRtf(toByteSource(rtf), {signal: new AbortController().signal})) {
    if (token.kind === "open") stack.push(underline);
    if (token.kind === "close") underline = stack.pop()!;
    if (token.kind === "control") {
      if (token.name === "plain" || token.name === "ulnone") underline = 0;
      if (token.name === "ul") underline = token.parameter === 0 ? 0 : 1;
      if (token.name === "uldb") underline = token.parameter === 0 ? 0 : 2;
    }
    if (token.kind === "text") for (const character of token.text.trim()) characters.push([character, underline]);
  }
  assert.deepEqual(characters, [["Plain", 0], ["Double", 2], ["Reset", 0], ["Single", 1], ["Plain", 0]]
    .flatMap(([text, value]) => [...text as string].map(character => [character, value])));
});
