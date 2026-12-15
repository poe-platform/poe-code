import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

it("preserves DOCX cell paragraphs, empty blocks, and inline formatting in HTML", async () => {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const p = (content: string) => `<w:p>${content}</w:p>`;
  const first = run("First"), second = run("Second");
  const cases = [
    {content: p(first) + p(second), expected: "<p>First</p><p>Second</p>"},
    {content: p(first) + p(run("Middle")) + p(second), expected: "<p>First</p><p>Middle</p><p>Second</p>"},
    {content: p(first) + "<w:p/>" + p(second), expected: "<p>First</p><p><br></p><p>Second</p>"},
    {content: p(run("First", "<w:b/>")) + p(second), expected: "<p><b>First</b></p><p>Second</p>"},
    {content: p(first) + p(run("Second", "<w:b/>")), expected: "<p>First</p><p><b>Second</b></p>"},
    {content: p(first), expected: "<p>First</p>"},
    {content: p(run("First ") + second), expected: "<p>First Second</p>"},
    {content: p(run("&lt;First&amp;&gt;", "<w:i/>")) + p(second), expected: "<p><i>&lt;First&amp;&gt;</i></p><p>Second</p>"},
    {content: "<w:p/>" + p(first) + p(""), expected: "<p><br></p><p>First</p><p><br></p>"}
  ];
  const body = `<w:tbl><w:tr>${cases.map(test => `<w:tc>${test.content}</w:tc>`).join("")}</w:tr></w:tbl>` + p(first) + p(second);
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
    assert.deepEqual(html.split("<td>").slice(1).map(cell => cell.split("</td>")[0]), cases.map(test => test.expected), route);
    assert.ok(html.includes("</table>\n<p style=\"margin-bottom:0pt;line-height:100%\">First</p>\n<p style=\"margin-bottom:0pt;line-height:100%\">Second</p>"), html);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  }
});
