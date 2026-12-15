import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded LibreOffice WASM source outlines: body-level Title/Subtitle styles have no
// outline; explicit outline level 0 and Heading1 remain level-one headings.
const cases = [
  {id: "Title", name: "Title", level: 9},
  {id: "Title", name: "Ordinary", level: 9},
  {id: "Custom", name: "Title", level: 9},
  {id: "Title", name: "Title", level: 0},
  {id: "Subtitle", name: "Subtitle", level: 9},
  {id: "Subtitle", name: "Ordinary", level: 9},
  {id: "Custom", name: "Subtitle", level: 9},
  {id: "Subtitle", name: "Subtitle", level: 0},
  {id: "Normal", name: "Normal", level: 9},
  {id: "Heading1", name: "Heading 1", level: 0}
];
const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["command", "file"] as const)
for (const test of cases)
it(`exports title-style semantics ${test.id}/${test.name} outline ${test.level} (${route})`, async () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:pStyle w:val="${test.id}"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/><w:b/></w:rPr><w:t>Document &lt;&amp;&gt;</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="paragraph" w:styleId="${test.id}"><w:name w:val="${test.name}"/><w:pPr><w:outlineLvl w:val="${test.level}"/></w:pPr></w:style></w:styles>`)
  });
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "html", "/input.docx"];
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const html = new TextDecoder().decode(await readFuseFile(fs, "/input.html"));
    const tag = test.level === 0 ? "h1" : "p";
    assert.ok(html.includes(`<${tag} `) && html.includes(`</${tag}>`), html);
    assert.ok(html.includes("Document &lt;&amp;&gt;"), html);
    const [block] = parseHtmlBlocks(html);
    assert.equal(block?.kind, test.level === 0 ? "heading" : "paragraph");
    assert.equal(block.text, "Document <&>");
    for (const style of block.styles!) {
      assert.equal(style.bold, true);
      assert.equal(style.size, 12);
      assert.equal(style.fontFamily, "Times New Roman");
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  } finally {await fs.destroy();}
});
