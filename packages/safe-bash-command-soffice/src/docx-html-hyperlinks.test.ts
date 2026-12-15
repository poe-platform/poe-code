import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

it("retains external DOCX hyperlink ownership and escaped destinations in HTML", async () => {
  const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const link = (id: string, content = run("Target")) => `<w:hyperlink r:id="${id}">${content}</w:hyperlink>`;
  const cases = [
    {content: link("https"), expected: '<a href="https://example.org/report">Target</a>'},
    {content: link("query"), expected: '<a href="https://example.org/report?a=1&amp;b=2#part">Target</a>'},
    {content: link("mail"), expected: '<a href="mailto:reader@example.org">Target</a>'},
    {content: link("https", run("Target", "<w:b/>")), expected: '<a href="https://example.org/report"><b>Target</b></a>'},
    {content: link("https", run("Tar") + run("get")), expected: '<a href="https://example.org/report">Target</a>'},
    {content: run("Target"), expected: "Target"},
    {content: link("missing"), expected: "Target"},
    {content: link("internal"), expected: "Target"},
    {content: '<w:hyperlink w:anchor="bookmark">' + run("Target") + '</w:hyperlink>', expected: '<a href="#bookmark">Target</a>'},
    {content: link("escaped", run("&lt;Target&amp;&gt;")), expected: '<a href="https://example.org/?q=&quot;quoted&quot;&amp;v=&lt;value&gt;">&lt;Target&amp;&gt;</a>'},
    {content: link("https") + link("mail"), expected: '<a href="https://example.org/report">Target</a><a href="mailto:reader@example.org">Target</a>'},
    {content: link("https") + run(" between ") + link("https"), expected: '<a href="https://example.org/report">Target</a> between <a href="https://example.org/report">Target</a>'}
  ];
  const paragraph = (content: string) => `<w:p>${run("Before ")}${content}${run(" After")}</w:p>`;
  const body = cases.map(test => paragraph(test.content)).join("") +
    `<w:tbl><w:tr><w:tc>${paragraph(link("https"))}</w:tc><w:tc>${paragraph(run("Target"))}</w:tc></w:tr></w:tbl>` +
    `<w:p>${link("https", run("Tar") + '<w:r><w:br/></w:r>' + run("get", "<w:i/>"))}</w:p>`;
  const relationships = [
    ["https", "https://example.org/report", "External"],
    ["query", "https://example.org/report?a=1&amp;b=2#part", "External"],
    ["mail", "mailto:reader@example.org", "External"],
    ["unused", "https://unused.example.org/", "External"],
    ["internal", "local.xml", "Internal"],
    ["escaped", "https://example.org/?q=&quot;quoted&quot;&amp;v=&lt;value&gt;", "External"]
  ].map(([id, target, mode]) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target}" TargetMode="${mode}"/>`).join("");
  const encoder = new TextEncoder();
  const input = createStoredZipArchive({
    "word/document.xml": encoder.encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encoder.encode(`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relationships}</Relationships>`)
  });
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
    assert.deepEqual(html.replaceAll('<p style="margin-bottom:0pt;line-height:100%">', "<p>").split("<p>").slice(1).map(part => part.split("</p>")[0]), [
      ...cases.map(test => `Before ${test.expected} After`),
      'Before <a href="https://example.org/report">Target</a> After',
      'Before Target After',
      '<a href="https://example.org/report">Tar<br><i>get</i></a>'
    ], route);
    assert.ok(html.includes('<td><p>Before <a href="https://example.org/report">Target</a> After</p></td><td><p>Before Target After</p></td>'), html);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  }
});
