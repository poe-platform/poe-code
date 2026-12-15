import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

it("exports authored DOCX manual breaks as HTML structure through command and file SDK", async () => {
  const run = (content: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr>${content}</w:r>`;
  const first = "<w:t>First&lt;&amp;&gt;</w:t>", second = "<w:t>Second</w:t>";
  const cases = [
    {content: run(first + "<w:br/>" + second), expected: "First&lt;&amp;&gt;<br>Second"},
    {content: run(first) + run("<w:br/>") + run(second), expected: "First&lt;&amp;&gt;<br>Second"},
    {content: run(first + "<w:br/><w:br/>" + second), expected: "First&lt;&amp;&gt;<br><br>Second"},
    {content: run(first + '<w:br/><w:br w:type="textWrapping"/><w:br/>' + second), expected: "First&lt;&amp;&gt;<br><br><br>Second"},
    {content: run(first + "<w:br/>" + second, "<w:b/><w:i/>"), expected: "<b><i>First&lt;&amp;&gt;<br>Second</i></b>"},
    {content: run(first + "<w:cr/>" + second), expected: "First&lt;&amp;&gt;<br>Second"},
    {content: run(first) + run("<w:cr/>") + run(second), expected: "First&lt;&amp;&gt;<br>Second"},
    {content: run(first + "<w:cr/><w:cr/>" + second), expected: "First&lt;&amp;&gt;<br><br>Second"},
    {content: run(first + "<w:cr/><w:cr/><w:cr/>" + second), expected: "First&lt;&amp;&gt;<br><br><br>Second"},
    {content: run(first + '<w:cr/><w:br w:type="textWrapping"/><w:cr/>' + second), expected: "First&lt;&amp;&gt;<br><br><br>Second"},
    {content: run(first + "<w:cr/>" + second, "<w:b/><w:i/>"), expected: "<b><i>First&lt;&amp;&gt;<br>Second</i></b>"},
    {content: run(first + "<w:br/><w:cr/><w:br/>" + second), expected: "First&lt;&amp;&gt;<br><br><br>Second"},
    {content: run("<w:t>First Second</w:t>"), expected: "First Second"},
    {content: run("<w:t>First\nSecond</w:t>"), expected: "First\nSecond"},
    {content: run(first + '<w:br w:type="page"/>' + second), expected: "First&lt;&amp;&gt;\nSecond"},
    {content: run(first + '<w:br w:type="column"/>' + second), expected: "First&lt;&amp;&gt;\nSecond"}
  ];
  const tableCases = [cases[0]!, cases[5]!, cases[8]!, cases[10]!];
  const body = cases.map(test => `<w:p>${test.content}</w:p>`).join("") +
    `<w:tbl><w:tr>${tableCases.map(test => `<w:tc><w:p>${test.content}</w:p></w:tc>`).join("")}</w:tr></w:tbl>` +
    `<w:p>${run(first)}</w:p><w:p>${run(second)}</w:p>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  for (const route of ["command", "file"] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "html", "/input.docx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    const html = new TextDecoder().decode(await readFuseFile(fs, "/input.html"));
    const paragraphs = html.replaceAll('<p style="margin-bottom:0pt;line-height:100%">', "<p>").split("<p>").slice(1).map(part => part.split("</p>")[0]);
    assert.deepEqual(paragraphs, [...cases.map(test => test.expected), ...tableCases.map(test => test.expected), "First&lt;&amp;&gt;", "Second"], route);
    assert.ok(html.includes(`<table>\n  <tr>${tableCases.map(test => `<td><p>${test.expected}</p></td>`).join("")}</tr>\n</table>`), html);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  }
});
