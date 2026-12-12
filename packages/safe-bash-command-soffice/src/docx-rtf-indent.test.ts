import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { renderRtf } from "safe-bash-command-unrtf";
import { docxMetadata } from "./docx-parts.js";

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  let diagnostic = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.ok(Buffer.from(await readFuseFile(fs, "/input.docx")).equals(input));
  return new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
}

for (const [name, left, first] of [["plain", 0, 0], ["left36", 720, 0], ["first18", 0, 360], ["hanging18", 720, -360]] as const) {
  it(`preserves editable ${name} paragraph indentation and line breaks`, async () => {
    const input = await readFile(new URL(`./fixtures/docx-rtf-indent/docx-rtf-layout-${name}.docx`, import.meta.url));
    const rtf = await convert(input);
    if (left || first) assert.ok(rtf.includes(`\\li${left}\\ri0\\fi${first} `), rtf);
    else assert.ok(!rtf.includes("\\li0"), rtf);
    let text = "";
    for await (const bytes of renderRtf(toByteSource(rtf), {format: "text", signal: new AbortController().signal})) text += new TextDecoder().decode(bytes);
    assert.equal(text.trim(), "First\nSecond");
  });
}

it("resolves inherited indentation, explicit zero overrides, and resets the following paragraph", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, text]) => [name, encode(text)])),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Indented"><w:pPr><w:ind w:left="720" w:right="180" w:hanging="360"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Indented"/></w:style></w:styles>'),
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Child"/></w:pPr><w:r><w:t>Inherited</w:t></w:r></w:p><w:p><w:pPr><w:pStyle w:val="Child"/><w:ind w:left="0" w:right="0" w:hanging="0"/></w:pPr><w:r><w:t>Zero</w:t></w:r></w:p><w:p><w:r><w:t>Plain</w:t></w:r></w:p></w:body></w:document>')
  });
  const paragraphs = (await convert(input)).split("\n").filter(line => line.startsWith("{\\pard"));
  assert.equal(paragraphs.length, 3);
  assert.ok(paragraphs[0]!.includes("\\li720\\ri180\\fi-360 "), paragraphs[0]);
  for (const paragraph of paragraphs.slice(1)) assert.ok(paragraph.startsWith("{\\pard") && !paragraph.includes("\\li") && !paragraph.includes("\\ri") && !paragraph.includes("\\fi"), paragraph);
  for (const [index, text] of ["Inherited", "Zero", "Plain"].entries()) assert.ok(paragraphs[index]!.includes(text));
});
