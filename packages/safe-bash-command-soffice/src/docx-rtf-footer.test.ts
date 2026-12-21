import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { renderRtf } from "safe-bash-command-unrtf";
import { createStoredZipArchive, runSofficeFileCli } from "./index.js";

const source = await readFile(new URL("./fixtures/docx-rtf-footer-story.docx", import.meta.url));
const decoder = new TextDecoder();

it("retains the default footer as an editable story with its font, size and page offset", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], { stdout: {async write() {}}, stderr: {async write() {}}, filesystem: fs });
  assert.equal(result.exitCode, 0);
  const rtf = decoder.decode(await readFuseFile(fs, "/input.rtf"));
  const start = rtf.indexOf("{\\footer ");
  assert.ok(start >= 0, "missing default footer destination");
  let end = start + 1, depth = 1;
  for (; depth; end++) {
    assert.ok(end < rtf.length, "unclosed footer destination");
    if (rtf[end] === "\\") end++;
    else if (rtf[end] === "{") depth++;
    else if (rtf[end] === "}") depth--;
  }
  const footer = rtf.slice(start, end);
  assert.ok(footer.includes("FOOTER marker"));
  // Recorded LibreOffice WASM reopen: inherited spacing puts the baseline at
  // Y741.40, rather than Y753.45 when the footer loses its paragraph properties.
  assert.ok(footer.includes("\\sa200\\sl276\\slmult1"), footer);
  assert.ok(!footer.includes("BODY marker"));
  const properties = footer.slice(0, footer.indexOf(" FOOTER marker")).split("\\");
  for (const property of ["f1", "fs24"]) assert.ok(properties.includes(property), footer);
  assert.ok(rtf.includes("{\\f1\\fnil Arial;}"));
  assert.ok(rtf.includes("\\footery720"));
  let body = "";
  for await (const bytes of renderRtf(toByteSource(rtf.slice(0, start) + rtf.slice(end)), {format: "text", signal: new AbortController().signal})) body += decoder.decode(bytes);
  assert.equal(body.trim(), "BODY marker");
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(source));
});

it("keeps source and existing destination intact when footer output exceeds the budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  await writeFuseFile(fs, "/input.rtf", new TextEncoder().encode("saved"));
  const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {stdout: {async write() {}}, stderr: {async write() {}}, filesystem: fs, limits: {maxOutputBytes: 1}});
  assert.equal(result.exitCode, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), new Uint8Array(source));
  assert.equal(decoder.decode(await readFuseFile(fs, "/input.rtf")), "saved");
});


it("resolves footer style inheritance and resets spacing for each paragraph", async () => {
  const encode = (text: string) => new TextEncoder().encode(text);
  const paragraph = (properties: string, text: string) => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const input = createStoredZipArchive({
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>'),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="footer" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer.xml"/></Relationships>'),
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:after="200" w:line="276"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Parent"><w:pPr><w:spacing w:before="120" w:after="400" w:line="480" w:lineRule="exact"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style></w:styles>'),
    "word/footer.xml": encode(`<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${paragraph('<w:pStyle w:val="Child"/>', "Inherited")}${paragraph('<w:pStyle w:val="Child"/><w:spacing w:before="0" w:after="0" w:lineRule="auto"/>', "Override")}${paragraph("", "Default")}</w:ftr>`)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {stdout: {async write() {}}, stderr: {async write() {}}, filesystem: fs});
    assert.equal(result.exitCode, 0);
    const rtf = decoder.decode(await readFuseFile(fs, "/input.rtf"));
    const paragraphs = rtf.slice(rtf.indexOf("{\\footer ")).split("\\pard\\plain");
    assert.ok(paragraphs[2]!.startsWith("\\ql\\sb120\\sa400\\sl-480\\slmult0 "), rtf);
    assert.ok(paragraphs[2]!.includes("Inherited"));
    assert.ok(paragraphs[3]!.startsWith("\\ql\\sb0\\sa0\\sl240\\slmult1 "), rtf);
    assert.ok(paragraphs[3]!.includes("Override"));
    assert.ok(paragraphs[4]!.startsWith("\\ql\\sa200\\sl276\\slmult1 "), rtf);
    assert.ok(paragraphs[4]!.includes("Default"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally { await fs.destroy(); }
});
