import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, createStoredZipArchive} from "./index.js";

const defaults = '<w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:before="120" w:after="200" w:line="276"/></w:pPr></w:pPrDefault></w:docDefaults>';
const styles = '<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:spacing w:after="320"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:basedOn w:val="Base"/><w:pPr><w:spacing w:line="360" w:lineRule="exact"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Selected"><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="80"/></w:pPr></w:style>';

for (const position of [0, 1, 2]) for (const [name, style, empty, expected] of [
  ["document defaults, self-closing", "", "<w:p/>", [120, 200, 276, 1]],
  ["document defaults, paired", "", "<w:p></w:p>", [120, 200, 276, 1]],
  ["default style chain, self-closing", styles, "<w:p/>", [120, 320, -360, 0]],
  ["default style chain, paired", styles, "<w:p></w:p>", [120, 320, -360, 0]],
  ["selected style chain", styles, '<w:p><w:pPr><w:pStyle w:val="Selected"/></w:pPr></w:p>', [80, 320, -360, 0]],
  ["explicit zero overrides", styles, '<w:p><w:pPr><w:pStyle w:val="Selected"/><w:spacing w:before="0" w:after="0" w:lineRule="auto"/></w:pPr></w:p>', [0, 0, 240, 1]]
] as const) it(`retains empty cell paragraph spacing at ${position}: ${name}`, async () => {
  const paragraphs = ["First", "Second"].map(text => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`);
  paragraphs.splice(position, 0, empty);
  const encoder = new TextEncoder(), source = createStoredZipArchive({
    "word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr><w:tc>${paragraphs.join("")}</w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": encoder.encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${defaults}${style}</w:styles>`)
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  const result = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "rtf", "/input.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  const texts = [""], spacing: Record<string, number | undefined>[] = [{}];
  let inCell = false, cells = 0, rows = 0;
  for await (const token of tokenizeRtf(toByteSource(await readFuseFile(fs, "/input.rtf")), {signal: new AbortController().signal})) {
    if (token.kind === "control") {
      if (token.name === "intbl") inCell = true;
      if (token.name === "par" && inCell) { texts.push(""); spacing.push({}); }
      if (token.name === "cell") { inCell = false; cells++; }
      if (token.name === "row") rows++;
      assert.notEqual(token.name, "line");
      if (inCell && ["sb", "sa", "sl", "slmult"].includes(token.name)) spacing.at(-1)![token.name] = token.parameter;
    } else if (token.kind === "byte" && inCell) texts[texts.length - 1] += String.fromCharCode(token.byte);
  }
  const expectedTexts = ["First", "Second"];
  expectedTexts.splice(position, 0, "");
  assert.deepEqual(texts, expectedTexts);
  assert.deepEqual(["sb", "sa", "sl", "slmult"].map(control => spacing[position]![control]), expected);
  assert.equal(cells, 1);
  assert.equal(rows, 1);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
