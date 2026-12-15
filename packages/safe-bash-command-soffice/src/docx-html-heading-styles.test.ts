import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const cases = [
  ...[23, 24, 25, 26, 48].flatMap(size => ["", '<w:b w:val="0"/>', "<w:b/>"].map(bold => ({id: "P", name: "Ordinary Body", size, bold, heading: false}))),
  {id: "Normal", name: "Normal", size: 48, bold: "<w:b/>", heading: false},
  {id: "Heading1", name: "Heading 1", size: 48, bold: "<w:b/>", heading: true}
];

for (const mode of ["file", "sync"]) for (const test of cases) it(`${mode} exports ${test.name} at ${test.size / 2}pt ${test.bold || "without bold"} with its paragraph semantics`, async () => {
  const reset = '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:b w:val="0"/>';
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p><w:pPr><w:pStyle w:val="${test.id}"/><w:rPr>${reset}</w:rPr></w:pPr><w:r><w:rPr>${reset}</w:rPr><w:t>Before Target&lt;&amp;&gt; After</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="paragraph" w:styleId="${test.id}"><w:name w:val="${test.name}"/><w:pPr><w:outlineLvl w:val="${test.heading ? 0 : 9}"/></w:pPr><w:rPr><w:sz w:val="${test.size}"/>${test.bold}</w:rPr></w:style></w:styles>`)
  });
  let output: Uint8Array;
  if (mode === "sync") {
    const files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), input);
    output = files.get("/input.html")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const result = await runSofficeFileCli(["--headless", "--convert-to", "html", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    output = await readFuseFile(fs, "/input.html");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  }
  const html = new TextDecoder().decode(output);
  if (test.heading) {
    assert.ok(html.includes(mode === "file" ? '<h1 style="margin-bottom:0pt;line-height:100%">' : "<h1>") && html.includes("</h1>"), html);
  } else {
    assert.ok(html.includes(`<p${mode === "file" ? ' style="margin-bottom:0pt;line-height:100%"' : ""}><span style="font-size:12pt${mode === "file" ? ";font-family:&quot;Arial&quot;" : ""}">Before Target&lt;&amp;&gt; After</span></p>`), html);
  }
});
