import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {renderRtf, tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, createStoredZipArchive, runSofficeFileCli} from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const encode = (text: string) => new TextEncoder().encode(text);
const edges = (left?: number, right?: number) => `${left === undefined ? "" : `<w:left w:w="${left}" w:type="dxa"/>`}${right === undefined ? "" : `<w:right w:w="${right}" w:type="dxa"/>`}`;
function fixture(table: string, cell: string, styles = "") {
  const paragraph = (text: string) => `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="0" w:line="240"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblInd w:w="240" w:type="dxa"/>${table}</w:tblPr><w:tblGrid><w:gridCol w:w="2880"/><w:gridCol w:w="1440"/></w:tblGrid><w:tr><w:tc><w:tcPr>${cell}</w:tcPr>${paragraph("First")}${paragraph("Next")}</w:tc><w:tc>${paragraph("Second")}</w:tc></w:tr><w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${paragraph("Third")}</w:tc></w:tr></w:tbl>${paragraph("After")}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${ns}">${styles}</w:styles>`)
  });
}

const style = '<w:style w:type="table" w:styleId="Base"><w:tblPr><w:tblCellMar>' + edges(480, 240) + '</w:tblCellMar></w:tblPr></w:style><w:style w:type="table" w:styleId="Child" w:default="1"><w:basedOn w:val="Base"/><w:tblPr><w:tblCellMar>' + edges(108) + '</w:tblCellMar></w:tblPr></w:style>';
// Recorded LibreOffice WASM 24.8.8: left uses clpadt (the Writer compatibility
// swap), right uses clpadr, both measured in twips with unit flag 3.
for (const route of ["command", "file"] as const) for (const [name, table, cell, styles, expected] of [
  ["default", "", "", "", [[108, 108], [108, 108], [108, 108]]],
  ["zero", `<w:tblCellMar>${edges(0, 0)}</w:tblCellMar>`, "", "", [[0, 0], [0, 0], [0, 0]]],
  ["asymmetric", `<w:tblCellMar>${edges(480, 240)}</w:tblCellMar>`, "", "", [[480, 240], [480, 240], [480, 240]]],
  ["right only", `<w:tblCellMar>${edges(undefined, 480)}</w:tblCellMar>`, "", "", [[108, 480], [108, 480], [108, 480]]],
  ["cell override", `<w:tblCellMar>${edges(480, 240)}</w:tblCellMar>`, `<w:tcMar>${edges(0, 480)}</w:tcMar>`, "", [[0, 480], [480, 240], [480, 240]]],
  ["style chain", "", `<w:tcMar>${edges(undefined, 0)}</w:tcMar>`, style, [[108, 0], [108, 240], [108, 240]]],
  ["direct table override", '<w:tblStyle w:val="Child"/><w:tblCellMar>' + edges(0) + '</w:tblCellMar>', "", style, [[0, 240], [0, 240], [0, 240]]],
  ["logical edges", '<w:tblCellMar><w:start w:w="480"/><w:end w:w="240"/></w:tblCellMar>', '<w:tcMar><w:start w:w="0"/></w:tcMar>', "", [[0, 240], [480, 240], [480, 240]]]
] as const) it(`retains ${name} horizontal DOCX cell padding in RTF (${route})`, async () => {
  const input = fixture(table, cell, styles), original = input.slice(), fs = createMemoryFuseFileSystem();
  const signal = new AbortController().signal;
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
    const output = await readFuseFile(fs, "/input.rtf"), controls = new Map<string, (number | undefined)[]>();
    for await (const token of tokenizeRtf(toByteSource(output), {signal})) if (token.kind === "control") {
      const values = controls.get(token.name) ?? [];
      values.push(token.parameter); controls.set(token.name, values);
    }
    assert.deepEqual(controls.get("clpadt"), expected.map(pair => pair[0]));
    assert.deepEqual(controls.get("clpadr"), expected.map(pair => pair[1]));
    assert.deepEqual(controls.get("clpadft"), [3, 3, 3]);
    assert.deepEqual(controls.get("clpadfr"), [3, 3, 3]);
    assert.equal(controls.has("clpadl"), false);
    assert.deepEqual(controls.get("cellx"), [3120, 4560, 4560]);
    assert.deepEqual(controls.get("trleft"), [240, 240]);
    assert.equal(controls.get("cell")?.length, 3);
    assert.equal(controls.get("row")?.length, 2);
    assert.equal(controls.get("qc")?.length, 5);
    assert.deepEqual(controls.get("fs"), [24, 24, 24, 24, 24]);
    assert.deepEqual(controls.get("sl"), [240, 240, 240, 240, 240]);
    assert.deepEqual(controls.get("sb"), [0, 0, 0, 0, 0]);
    assert.deepEqual(controls.get("sa"), [0, 0, 0, 0, 0]);
    let text = "";
    for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal})) text += new TextDecoder().decode(bytes);
    assert.equal(text.trim(), "First\nNext\tSecond\t\nThird\t\nAfter");
  } finally {await fs.destroy();}
});
