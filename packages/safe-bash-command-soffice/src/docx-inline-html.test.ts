import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

it("exports DOCX inline bold and italic through the public command without losing text or escaping", async () => {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const runs = run("Plain ") + run("italic", "<w:i/>") + run(" and ") + run("bold", '<w:b w:val="true"/>') + run(" text. ") +
    run("&lt;both&gt;&amp;", '<w:b w:val="1"/><w:i w:val="on"/>') +
    run(" normal", '<w:b w:val="0"/><w:i w:val="false"/>') + run(" off", '<w:b w:val="off"/>');
  const paragraph = `<w:p>${runs}</w:p>`;
  const source = docxDocumentPrefix + paragraph + `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${runs}</w:p>` +
    `<w:p><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>${runs}</w:p>` +
    `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` + docxDocumentSuffix;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", createStoredZipArchive(Object.fromEntries(Object.entries({
    ...docxMetadata, "word/document.xml": source,
    "word/numbering.xml": '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>' 
  }).map(([name, text]) => [name, new TextEncoder().encode(text)]))));
  let stderr = "";
  const result = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "html", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.equal(stderr, "");
  const html = new TextDecoder().decode(await readFuseFile(fs, "/input.html"));
  const expected = "Plain <i>italic</i> and <b>bold</b> text. <b><i>&lt;both&gt;&amp;</i></b> normal off";
  for (const tag of ["p", "li"]) assert.ok(html.includes(`<${tag}${tag === "li" ? "" : ' style="margin-bottom:0pt;line-height:100%"'}>${expected}</${tag}>`), html);
  assert.ok(html.includes('><span style="font-weight:normal">Plain </span><span style="font-weight:normal"><i>italic</i></span><span style="font-weight:normal"> and </span><b>bold</b><span style="font-weight:normal"> text. </span><b><i>&lt;both&gt;&amp;</i></b><span style="font-weight:normal"> normal</span><span style="font-weight:normal"> off</span></h1>'), html);
  assert.ok(html.includes(`<td><p>${expected}</p></td>`), html);
});
