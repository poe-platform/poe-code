import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

it("retains named DOCX destinations at their own paragraph starts in HTML", async () => {
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const p = (content: string) => `<w:p>${content}</w:p>`;
  const mark = (name: string, id = "1") => `<w:bookmarkStart w:id="${id}" w:name="${name}"/>`;
  const end = '<w:bookmarkEnd w:id="1"/>';
  const link = '<w:hyperlink w:anchor="Forward">' + run("Go ") + run("forward") + '</w:hyperlink>';
  const cases = [
    {xml: link, html: '<a href="#Forward">Go forward</a>'},
    {xml: run("Same ") + mark("Forward") + run("text") + end, html: '<a name="Forward"></a>Same text'},
    {xml: mark("Backward") + run("Same text") + end, html: '<a name="Backward"></a>Same text'},
    {xml: '<w:hyperlink w:anchor="Backward">' + run("Go back") + '</w:hyperlink>', html: '<a href="#Backward">Go back</a>'},
    ...["Point", "Target_Ω", "First", "Second", "Cell", "&lt;&amp;&quot;Ω&gt;"].map(name => ({
      xml: run("Before ") + `<w:hyperlink w:anchor="${name}"><w:r><w:rPr><w:b/></w:rPr><w:t>Open</w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>target</w:t></w:r></w:hyperlink>` + run(" After"),
      html: `Before <a href="#${name}"><b>Open</b><i>target</i></a> After`
    })),
    {xml: '<w:hyperlink w:anchor="First">' + run("Same") + '</w:hyperlink><w:hyperlink w:anchor="Second">' + run("Same") + '</w:hyperlink>', html: '<a href="#First">Same</a><a href="#Second">Same</a>'},
    {xml: '<w:hyperlink w:anchor="">' + run("Empty target") + '</w:hyperlink>', html: 'Empty target'},
    {xml: run("Same text"), html: "Same text"},
    {xml: mark("Point") + end + run("Point target"), html: '<a name="Point"></a>Point target'},
    {xml: mark("Target_Ω") + run("Unicode") + end, html: '<a name="Target_Ω"></a>Unicode'},
    {xml: mark("Unused") + run("Unused") + end, html: '<a name="Unused"></a>Unused'},
    {xml: mark("First") + run("Two ") + mark("Second", "2") + run("targets") + end + '<w:bookmarkEnd w:id="2"/>', html: '<a name="First"></a><a name="Second"></a>Two targets'},
    {xml: mark("&lt;&amp;&quot;Ω&gt;") + run("&lt;Text&amp;&gt;") + end, html: '<a name="&lt;&amp;&quot;Ω&gt;"></a>&lt;Text&amp;&gt;'},
    {xml: mark("Empty") + end, html: '<a name="Empty"></a>'},
    {xml: '<w:bookmarkStart w:id="3"/>' + run("Unnamed"), html: 'Unnamed'}
  ];
  const body = cases.map(test => p(test.xml)).join("") +
    `<w:tbl><w:tr><w:tc>${p(run("Same text"))}${p(run("Same ") + mark("Cell") + run("text") + end)}</w:tc></w:tr></w:tbl>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  for (const route of ["async", "command", "file"] as const) {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "html", "/input.docx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    let output: Uint8Array;
    if (route === "async") {
      const files = new Map([["/input.docx", input.slice()]]);
      assert.equal((await runSofficeCli(args, files)).exitCode, 0);
      assert.deepEqual(files.get("/input.docx"), input);
      output = files.get("/input.html")!;
    } else {
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
      });
      assert.equal(result.exitCode, 0);
      output = await readFuseFile(fs, "/input.html");
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
    }
    const html = new TextDecoder().decode(output);
    assert.deepEqual(html.replaceAll('<p style="margin-bottom:0pt;line-height:100%">', "<p>").split("<p>").slice(1).map(part => part.split("</p>")[0]), [
      ...cases.map(test => test.html), "Same text", '<a name="Cell"></a>Same text'
    ], route);
    assert.ok(html.includes('<td><p>Same text</p><p><a name="Cell"></a>Same text</p></td>'), html);
  }
});
