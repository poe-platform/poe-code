import assert from "node:assert/strict";
import {it} from "node:test";
import {toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createStoredZipArchive, runSofficeCli} from "./index.js";

for (const aligned of [false, true]) for (const linebreak of [false, true]) it(`retains cell paragraph boundaries (alignment ${aligned}, linebreak ${linebreak})`, async () => {
  const p = (text: string, alignment: string) => `<w:p>${aligned ? `<w:pPr><w:jc w:val="${alignment}"/></w:pPr>` : ""}<w:r>${text}</w:r></w:p>`;
  const body = linebreak ? p("<w:t>First</w:t><w:br/><w:t>Second</w:t>", "center") : p("<w:t>First</w:t>", "center") + p("<w:t>Second</w:t>", "right");
  const source = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc>${body}</w:tc></w:tr></w:tbl></w:body></w:document>`)});
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const controls: string[] = [];
  for await (const token of tokenizeRtf(toByteSource(files.get("/input.rtf")!), {signal: new AbortController().signal})) if (token.kind === "control") controls.push(token.name);
  assert.equal(controls.filter(name => name === "par").length, linebreak ? 0 : 1);
  assert.equal(controls.filter(name => name === "line").length, linebreak ? 1 : 0);
  assert.equal(controls.filter(name => name === "cell").length, 1);
  if (aligned) assert.deepEqual(controls.filter(name => ["qc", "qr"].includes(name)), linebreak ? ["qc"] : ["qc", "qr"]);
  const output = new TextDecoder().decode(files.get("/input.rtf")!);
  assert.ok(output.includes("First") && output.includes("Second"), output);
  assert.deepEqual(files.get("/input.docx"), source);
});

// LibreOffice WASM 24.8.8 (@matbee/libreoffice-converter 2.7.2) retains
// self-closing empty paragraphs before, between, and after the text paragraphs.
for (const aligned of [false, true]) for (const empty of ["<w:p/>", "<w:p></w:p>"]) for (const position of [0, 1, 2])
  it(`retains empty cell paragraph at ${position} (${empty}, alignment ${aligned})`, async () => {
    const paragraphs = ["First", "Second"].map((text, index) => `<w:p>${aligned ? `<w:pPr><w:jc w:val="${index ? "right" : "center"}"/></w:pPr>` : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`);
    paragraphs.splice(position, 0, empty);
    const source = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc>${paragraphs.join("")}</w:tc></w:tr></w:tbl></w:body></w:document>`)});
    const files = new Map([["/input.docx", source]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const texts = [""], alignments: string[] = [];
    let inCell = false, cells = 0, rows = 0, breaks = 0;
    for await (const token of tokenizeRtf(toByteSource(files.get("/input.rtf")!), {signal: new AbortController().signal})) {
      if (token.kind === "control") {
        if (token.name === "intbl") inCell = true;
        if (token.name === "par" && inCell) texts.push("");
        if (token.name === "line") breaks++;
        if (token.name === "cell") { inCell = false; cells++; }
        if (token.name === "row") rows++;
        if (inCell && ["ql", "qc", "qr"].includes(token.name)) alignments.push(token.name);
      } else if (token.kind === "byte" && inCell) texts[texts.length - 1] += String.fromCharCode(token.byte);
    }
    const expected = ["First", "Second"];
    expected.splice(position, 0, "");
    assert.deepEqual(texts, expected);
    const expectedAlignments = aligned ? ["qc", "qr"] : ["ql", "ql"];
    expectedAlignments.splice(position, 0, "ql");
    assert.deepEqual(alignments, expectedAlignments);
    assert.equal(breaks, 0);
    assert.equal(cells, 1);
    assert.equal(rows, 1);
    assert.deepEqual(files.get("/input.docx"), source);
  });
