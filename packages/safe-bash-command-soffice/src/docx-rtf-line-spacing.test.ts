import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const encode = (text: string) => new TextEncoder().encode(text);
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text.split("\n").join("</w:t><w:br/><w:t>")}</w:t></w:r></w:p>`;
const defaults = '<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>';
const styles = '<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:pPr><w:spacing w:line="480" w:lineRule="exact"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Base"/></w:style>';

for (const route of ["command", "file"] as const) for (const table of [false, true]) {
  for (const [name, properties, styleXml, line, multiple] of [
    ["single", '<w:spacing w:line="240" w:lineRule="auto"/>', "", 240, 1],
    ["115 percent", '<w:spacing w:line="276" w:lineRule="auto"/>', "", 276, 1],
    ["exact 24pt", '<w:spacing w:line="480" w:lineRule="exact"/>', "", -480, 0],
    ["minimum 24pt", '<w:spacing w:line="480" w:lineRule="atLeast"/>', "", 480, 0],
    ["document defaults", "", defaults, 276, 1],
    ["style chain", '<w:pStyle w:val="Child"/>', defaults + styles, -480, 0],
    ["direct value override", '<w:pStyle w:val="Child"/><w:spacing w:line="600"/>', defaults + styles, -600, 0],
    ["direct rule override", '<w:pStyle w:val="Child"/><w:spacing w:lineRule="auto"/>', defaults + styles, 240, 1],
    ["direct single override", '<w:pStyle w:val="Child"/><w:spacing w:line="240" w:lineRule="auto"/>', defaults + styles, 240, 1]
  ] as const) it(`retains DOCX ${name} line spacing in editable RTF (${route}, table=${table})`, async () => {
    const body = paragraph("Before") + paragraph("First\nSecond\nThird\nFourth", properties) + paragraph("After");
    const source = createStoredZipArchive(Object.fromEntries(Object.entries({
      ...docxMetadata,
      "word/document.xml": docxDocumentPrefix + (table ? '<w:tbl><w:tblGrid><w:gridCol w:w="4320"/></w:tblGrid><w:tr><w:tc>' + body + '</w:tc></w:tr></w:tbl>' : body) + docxDocumentSuffix,
      "word/styles.xml": `<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styleXml}</w:styles>`
    }).map(([name, text]) => [name, encode(text)])));
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    try {
      await writeFuseFile(fs, "/input.docx", source);
      const args = ["--headless", "--convert-to", "rtf", "/input.docx"];
      let diagnostic = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
      const output = await readFuseFile(fs, "/input.rtf");
      const paragraphs: {line?: number; multiple?: number; breaks: number}[] = [];
      let current: typeof paragraphs[number] = {breaks: 0};
      const sizes: number[] = [], widths: number[] = [];
      let rows = 0, cells = 0;
      for await (const token of tokenizeRtf(toByteSource(output), {signal})) {
        if (token.kind !== "control") continue;
        if (token.name === "pard") current = {breaks: 0};
        if (token.name === "sl") current.line = token.parameter!;
        if (token.name === "slmult") current.multiple = token.parameter!;
        if (token.name === "line") current.breaks++;
        if (token.name === "fs") sizes.push(token.parameter!);
        assert.notEqual(token.name, "trrh", "paragraph spacing must not force row height");
        if (token.name === "cellx") widths.push(token.parameter!);
        if (token.name === "row") rows++;
        if (token.name === "cell") cells++;
        if (token.name === "par" || token.name === "cell") paragraphs.push({...current});
      }
      // LibreOffice WASM 24.8.8 uses signed twips for exact/minimum and
      // 240ths of a line for proportional spacing. Arial 12pt reopens at
      // 13.8pt (single), 15.85pt (115%), and 24pt (exact/minimum).
      // An auto-only override of exact spacing reopens at 13.8pt.
      const surrounding = styleXml ? {line: 276, multiple: 1, breaks: 0} : {breaks: 0};
      assert.deepEqual(paragraphs, [surrounding, {line, multiple, breaks: 3}, surrounding]);
      assert.deepEqual([...new Set(sizes)], [24]);
      assert.deepEqual(widths, table ? [4320] : []);
      assert.equal(rows, table ? 1 : 0);
      assert.equal(cells, table ? 1 : 0);
      let text = "";
      for await (const chunk of renderRtf(toByteSource(output), {format: "text", signal})) text += new TextDecoder().decode(chunk);
      assert.equal(text.trim(), "Before\nFirst\nSecond\nThird\nFourth\nAfter");
    } finally { await fs.destroy(); }
  });
}
