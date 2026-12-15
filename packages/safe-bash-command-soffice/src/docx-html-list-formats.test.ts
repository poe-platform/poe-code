import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

for (const [format, type, starts] of [
  ["lowerLetter", "a", [1, 4]], ["upperLetter", "A", [1, 4]],
  ["lowerRoman", "i", [1, 4]], ["upperRoman", "I", [1, 4]],
  ["decimal", "", [1, 4, 27]], ["bullet", "", [1]], ["", "", [1]]
] as const) for (const start of starts) it(`preserves HTML list format ${format || "plain"} starting at ${start}`, async () => {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const items = ["Alpha", "Beta", "Gamma&lt;&amp;&gt;"];
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${items.map(text => `<w:p>${format ? '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' : ""}<w:r><w:t>${text}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/numbering.xml": new TextEncoder().encode(`<w:numbering xmlns:w="${namespace}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${format === "bullet" ? "•" : "%1."}"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`)
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const result = await runSofficeFileCli(["--headless", "--convert-to", "html", "/input.docx"], {
    filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
  });
  assert.equal(result.exitCode, 0);
  const html = new TextDecoder().decode(await readFuseFile(fs, "/input.html"));
  const ordered = format && format !== "bullet";
  const expected = !format ? items.map(text => `<p style="margin-bottom:0pt;line-height:100%">${text}</p>\n`).join("")
    : `${ordered ? `<ol start="${start}"${type ? ` type="${type}"` : ""}>` : "<ul>"}\n${items.map((text, index) => `<li${ordered ? ` value="${start + index}"` : ""}>${text}</li>\n`).join("")}${ordered ? "</ol>" : "</ul>"}`;
  assert.ok(html.includes(expected), html);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
});
