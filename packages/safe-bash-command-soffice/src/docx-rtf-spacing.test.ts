import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

for (const [name, properties, styles, before, after] of [
  ["before", '<w:spacing w:before="360"/>', "", 360, undefined],
  ["after", '<w:spacing w:after="360"/>', "", undefined, 360],
  ["both", '<w:spacing w:before="123" w:after="360"/>', "", 123, 360],
  ["inherited", '<w:pStyle w:val="Child"/>', '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:before="360" w:after="120"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>', 360, 120],
  ["zero reset", '<w:pStyle w:val="Base"/><w:spacing w:before="0" w:after="0"/>', '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:before="360" w:after="120"/></w:pPr></w:style>', 0, 0],
  ["partial override", '<w:pStyle w:val="Base"/><w:spacing w:before="0"/>', '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:before="360" w:after="120"/></w:pPr></w:style>', 0, 120],
] as const) for (const cell of [false, true]) it(`preserves DOCX paragraph spacing in editable RTF: ${name} (cell ${cell})`, async () => {
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${ns}"><w:body>${cell ? "<w:tbl><w:tr><w:tc>" : ""}<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:b/><w:i/><w:sz w:val="28"/></w:rPr><w:t>Target</w:t></w:r></w:p>${cell ? "</w:tc></w:tr></w:tbl>" : ""}<w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${ns}">${styles}</w:styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let stderr = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "rtf", "/input.docx"], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    const paragraphs = new TextDecoder().decode(await readFuseFile(fs, "/input.rtf")).split("\\pard").slice(1);
    assert.equal(paragraphs.length, 2, "spacing must not add empty paragraphs");
    const controls = paragraphs[0]!.split(" ")[0]!.split("\\");
    for (const [control, value] of [["sb", before], ["sa", after]] as const) {
      assert.deepEqual(controls.filter(token => token.startsWith(control)), value === undefined ? [] : [control + value]);
      assert.ok(!paragraphs[1]!.includes("\\" + control), "spacing must not leak to the next paragraph");
    }
    assert.ok(paragraphs[0]!.includes("\\b\\i\\fs28 Target"), paragraphs[0]);
    assert.ok(paragraphs[1]!.includes("After"), paragraphs[1]);
  } finally {await fs.destroy();}
});

// LibreOffice WASM 24.8.8: 18pt after each cell paragraph moves row two
// by 18pt and the following body paragraph by 36pt (two rows).
for (const after of [0, 360]) it(`retains ${after} twips after each multiline cell without changing table topology`, async () => {
  const source = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl>${[0, 1].map(row => `<w:tr>${[0, 1].map(column => `<w:tc><w:p><w:pPr><w:spacing w:after="${after}"/></w:pPr><w:r><w:t>Cell${row}${column}</w:t><w:br/><w:t>Next</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p></w:body></w:document>`)});
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const output = new TextDecoder().decode(await readFuseFile(fs, "/input.rtf"));
    const paragraphs = output.split("\\pard").slice(1);
    assert.equal(paragraphs.length, 5);
    for (const paragraph of paragraphs.slice(0, 4)) {
      assert.ok(paragraph.split(" ")[0]!.split("\\").includes(`sa${after}`), paragraph);
      assert.ok(paragraph.includes("\\intbl"), paragraph);
      assert.ok(paragraph.includes("\\line ") && paragraph.includes("Next"), paragraph);
      assert.ok(paragraph.includes("\\cell}"), paragraph);
      assert.ok(!paragraph.includes("\\par"), "no artificial paragraph spacing");
    }
    assert.equal(output.split("\\row}").length - 1, 2);
    assert.ok(!output.includes("\\trrh"), "no artificial row height");
    assert.ok(!paragraphs[4]!.includes("\\sa"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
  } finally {await fs.destroy();}
});
