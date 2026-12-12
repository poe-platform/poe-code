import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const fixture = new Uint8Array(await readFile(new URL("./fixtures/rtf/page-field.docx", import.meta.url)));
const field = String.raw`{\field{\*\fldinst PAGE}{\fldrslt 1}}`;
const simple = '<w:fldSimple w:instr="PAGE"><w:r><w:t>99</w:t></w:r></w:fldSimple>';
const section = (start?: number) => `<w:sectPr>${start === undefined ? "" : `<w:pgNumType w:start="${start}"/>`}</w:sectPr>`;
function docx(body: string) {
  return createStoredZipArchive(Object.fromEntries(Object.entries({...docxMetadata,
    "word/document.xml": docxDocumentPrefix + body + docxDocumentSuffix
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
}
async function convert(input: Uint8Array, route: "command" | "file") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    return new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
  } finally {await fs.destroy();}
}

for (const route of ["command", "file"] as const) {
  // LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) reopens
  // the supplied fixture's exported RTF with Value: 1 / Value: 2.
  it(`retains live PAGE fields and the two source pages (${route})`, async () => {
    const rtf = await convert(fixture, route);
    assert.equal(rtf.split(field).length - 1, 2, rtf);
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.ok(!rtf.includes("99"), "discard stale cached page numbers");
  });

  it(`keeps simple, complex and table PAGE fields separate from adjacent text (${route})`, async () => {
    const complex = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PA</w:instrText></w:r>' +
      '<w:r><w:instrText>GE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      '<w:r><w:t>99</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';
    const rtf = await convert(docx('<w:p><w:r><w:t xml:space="preserve">Before 99 </w:t></w:r>' + simple + complex +
      '<w:r><w:t xml:space="preserve"> after café</w:t></w:r></w:p>' +
      `<w:tbl><w:tblGrid><w:gridCol w:w="4320"/></w:tblGrid><w:tr><w:tc><w:p>${simple}</w:p></w:tc></w:tr></w:tbl>`), route);
    assert.equal(rtf.split(field).length - 1, 3, rtf);
    let text = "";
    for await (const bytes of renderRtf(toByteSource(rtf), {format: "text", signal: new AbortController().signal})) text += new TextDecoder().decode(bytes);
    assert.equal(text.trim(), "Before 99 11 after café\n1", "field groups must close before adjacent text and cells");
  });

  // That WASM reader ignores RTF numbering starts (including its own exports).
  // Preserve the standard section controls for readers that support them.
  for (const start of [0, 5]) it(`retains page-number restart ${start} and subsequent continuation (${route})`, async () => {
    const rtf = await convert(docx(`<w:p>${simple}</w:p><w:p><w:pPr>${section(start)}</w:pPr></w:p>` +
      `<w:p>${simple}</w:p>${section()}`), route);
    const sections = rtf.split("\\sectd").slice(1);
    assert.equal(sections.length, 2);
    assert.ok(sections[0]!.includes(`\\pgnrestart\\pgnstarts${start}`), rtf);
    assert.ok(!sections[1]!.includes("\\pgnrestart"), "the next section continues numbering");
    assert.equal(rtf.split(field).length - 1, 2);
    assert.equal(rtf.split("\\sect\n").length - 1, 1);
    assert.ok(!rtf.includes("\\page\n"), "section transitions must not introduce an extra page");
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves source and destination on PAGE-field ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3);
  try {
    await writeFuseFile(fs, "/input.docx", fixture);
    await writeFuseFile(fs, "/input.rtf", previous);
    if (failure === "cancellation") controller.abort();
    let diagnostic = "";
    const execution = createSofficeCommand({limits: failure === "output limit" ? {maxOutputBytes: 200} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "rtf", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure === "cancellation") await assert.rejects(async () => execution, {name: "AbortError"});
    else {
      assert.equal((await execution).exitCode, 1);
      assert.ok(diagnostic.includes("outputBytes limit exceeded"), diagnostic);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), fixture);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
