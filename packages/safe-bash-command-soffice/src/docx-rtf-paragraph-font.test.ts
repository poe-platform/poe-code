import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

for (const defaultStyle of [false, true]) for (const table of [false, true]) for (const size of [8, 11, 24, 17.5])
it(`preserves paragraph-mark fonts independently of runs (${size}pt, table=${table}, defaultStyle=${defaultStyle})`, async () => {
  const resolved = defaultStyle ? size + 1 : size;
  const run = '<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr><w:t>First</w:t><w:br/><w:t>Next</w:t></w:r>';
  const paragraph = (properties: string, text = run) => `<w:p><w:pPr><w:spacing w:line="480" w:lineRule="auto"/>${properties}</w:pPr>${text}</w:p>`;
  const body = paragraph("") + paragraph('<w:pStyle w:val="Child"/>') + paragraph('<w:pStyle w:val="Child"/><w:rPr><w:sz w:val="37"/><w:rFonts w:ascii="Courier New"/></w:rPr>') + paragraph("", "") + paragraph('<w:rPr><w:sz w:val="37"/><w:rFonts w:ascii="Courier New"/></w:rPr>', "<w:r><w:t>Inherited</w:t></w:r>") + '<w:p/>' + '<w:p></w:p>' + paragraph('<w:rPr><w:sz w:val="37"/><w:rFonts w:ascii="Courier New"/></w:rPr>', "");
  const source = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...docxMetadata,
    "word/document.xml": docxDocumentPrefix + (table ? `<w:tbl><w:tblGrid><w:gridCol w:w="4320"/></w:tblGrid><w:tr><w:tc>${body}</w:tc></w:tr></w:tbl>` : body) + docxDocumentSuffix,
    "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman"/><w:sz w:val="${size * 2}"/></w:rPr></w:rPrDefault></w:docDefaults>${defaultStyle ? `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:sz w:val="${resolved * 2}"/></w:rPr></w:style>` : ""}<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:sz w:val="29"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--headless", "--convert-to", "rtf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) { diagnostic += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    let state = {size: 24, font: 0, line: 0, style: 0}, bodyStarted = false;
    const paragraphStyles = new Map<number, {size: number; font: number}>();
    const stack: typeof state[] = [], marks: typeof state[] = [], runs: number[] = [];
    const output = await readFuseFile(fs, "/input.rtf");
    for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
      if (token.kind === "open") stack.push({...state});
      if (token.kind === "close") {
        if (!bodyStarted && state.style) paragraphStyles.set(state.style, {size: state.size, font: state.font});
        state = stack.pop()!;
      }
      if (token.kind === "byte" && token.byte > 32 && bodyStarted) runs.push(state.size);
      if (token.kind !== "control") continue;
      if (token.name === "pard") { bodyStarted = true; state.line = 0; }
      if (token.name === "plain") { state.size = 24; state.font = 0; }
      if (token.name === "s") state.style = token.parameter!;
      if (token.name === "fs") state.size = token.parameter!;
      if (token.name === "f") state.font = token.parameter!;
      if (token.name === "sl") state.line = token.parameter!;
      if (token.name === "par" || token.name === "cell") marks.push({...state});
      assert.notEqual(token.name, "trrh");
    }
    assert.deepEqual(marks.map(mark => mark.size), [resolved * 2, 29, 37, resolved * 2, 37, resolved * 2, resolved * 2, 37]);
    for (const mark of marks) assert.deepEqual(paragraphStyles.get(mark.style), {size: mark.size, font: mark.font});
    assert.deepEqual(marks.map(mark => mark.line), [480, 480, 480, 480, 480, 0, 0, 480]);
    const rtf = new TextDecoder().decode(output);
    assert.ok(rtf.includes(`{\\f${marks[0]!.font}\\fnil Times New Roman;}`));
    assert.ok(rtf.includes(`{\\f${marks[2]!.font}\\fnil Courier New;}`));
    assert.ok(marks[0]!.font > 0);
    assert.equal(marks[0]!.font, marks[1]!.font);
    assert.notEqual(marks[0]!.font, marks[2]!.font);
    assert.equal(marks[5]!.font, marks[0]!.font, "self-closing empty paragraph inherits its typeface");
    assert.equal(marks[6]!.font, marks[0]!.font, "paired empty paragraph inherits its typeface");
    assert.equal(marks[7]!.font, marks[2]!.font, "empty paragraph retains its direct mark typeface");
    assert.deepEqual([...new Set(runs)], [...new Set([24, resolved * 2])]);
  } finally { await fs.destroy(); }
});

it("does not apply a direct paragraph-mark override to unformatted text", async () => {
  const source = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...docxMetadata,
    "word/document.xml": docxDocumentPrefix + '<w:p><w:pPr><w:rPr><w:rFonts w:ascii="Courier New"/><w:sz w:val="48"/></w:rPr></w:pPr><w:r><w:t>Text</w:t></w:r></w:p>' + docxDocumentSuffix
  }).map(([name, text]) => [name, new TextEncoder().encode(text)])));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    let state = {size: 24, font: 0}, body = false;
    const stack: typeof state[] = [], characters: typeof state[] = [];
    for await (const token of tokenizeRtf(toByteSource(await readFuseFile(fs, "/input.rtf")), {signal: new AbortController().signal})) {
      if (token.kind === "open") stack.push({...state});
      if (token.kind === "close") state = stack.pop()!;
      if (token.kind === "byte" && body && token.byte > 32) characters.push({...state});
      if (token.kind !== "control") continue;
      if (token.name === "pard") body = true;
      if (token.name === "plain") state = {size: 24, font: 0};
      if (token.name === "fs") state.size = token.parameter!;
      if (token.name === "f") state.font = token.parameter!;
    }
    assert.deepEqual(characters, Array.from("Text", () => ({size: 24, font: 0})));
  } finally { await fs.destroy(); }
});
