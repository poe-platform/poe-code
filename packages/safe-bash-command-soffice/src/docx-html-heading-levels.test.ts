import assert from "node:assert/strict";
import {it} from "node:test";
import {parse} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {parseHtmlBlocks} from "./html.js";

// Recorded source DOCX outlines from LibreOffice WASM 24.8.8.0.0
// (@matbee/libreoffice-converter 2.7.2). Changing only h1 to the authored
// h1..h6 restores these outlines when the exported HTML is read back.
const cases = [
  ...[1, 2, 3, 4, 5, 6].map(depth => ({name: `depth ${depth}`, levels: Array.from({length: depth}, (_, index) => index + 1)})),
  {name: "flat", levels: [1, 1, 1, 1, 1, 1]},
  {name: "body", levels: [0, 0, 0, 0, 0, 0]},
  {name: "branch", levels: [1, 2, 3, 2, 3, 1, 2]}
];
const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const properties = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/><w:sz w:val="24"/><w:b/>';
const inputFor = (levels: number[]) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${levels.map((level, index) => `<w:p><w:pPr><w:pStyle w:val="${level ? `Heading${level}` : "Normal"}"/></w:pPr><w:r><w:rPr>${properties}</w:rPr><w:t>Section ${index + 1} &lt;&amp;&gt;</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}">${[0, 1, 2, 3, 4, 5, 6].map(level => `<w:style w:type="paragraph" w:styleId="${level ? `Heading${level}` : "Normal"}"><w:name w:val="${level ? `Heading ${level}` : "Normal"}"/><w:pPr><w:outlineLvl w:val="${level ? level - 1 : 9}"/></w:pPr><w:rPr>${properties}</w:rPr></w:style>`).join("")}</w:styles>`)
});
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["command", "sync", "file"] as const)
for (const test of route === "file" ? [cases.at(-1)!] : cases)
it(`preserves DOCX HTML heading levels: ${test.name} (${route})`, async () => {
  const input = inputFor(test.levels), original = input.slice();
  const args = ["--headless", "--convert-to", "html", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync") {
    const files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    output = files.get("/input.html")!;
    assert.deepEqual(files.get("/input.docx"), original);
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/input.html");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
    } finally {await fs.destroy();}
  }
  const html = new TextDecoder().decode(output), document = parse(html);
  const root = document.childNodes.find(node => node.nodeName === "html");
  assert.ok(root && "childNodes" in root);
  const body = root.childNodes.find(node => node.nodeName === "body");
  assert.ok(body && "childNodes" in body);
  assert.deepEqual(body.childNodes.filter(node => "tagName" in node).map(node => node.nodeName), test.levels.map(level => level ? `h${level}` : "p"));
  const blocks = parseHtmlBlocks(html);
  assert.deepEqual(blocks.map(block => block.text), test.levels.map((_, index) => `Section ${index + 1} <&>`));
  for (const [index, level] of test.levels.entries()) {
    assert.ok(html.includes(`</${level ? `h${level}` : "p"}>`));
    assert.ok(html.includes(`Section ${index + 1} &lt;&amp;&gt;`));
    for (const style of blocks[index]!.styles!) {
      assert.equal(style.bold, true);
      assert.equal(style.size, 12);
      if (route !== "sync") assert.equal(style.fontFamily, "Times New Roman");
    }
  }
});
