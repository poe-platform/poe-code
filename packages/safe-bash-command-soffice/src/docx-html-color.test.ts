import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const cases = [
  ...["D02030", "208040", "2040C0", "FFFFFF", "000000", "auto"].map(color => ({name: color, paragraph: "", properties: `<w:color w:val="${color}"/>`, color: color === "auto" ? "000000" : color.toLowerCase()})),
  {name: "plain", paragraph: "", properties: "", color: undefined},
  {name: "character", paragraph: "", properties: '<w:rStyle w:val="Emphasis"/>', color: "d02030"},
  {name: "derived", paragraph: "", properties: '<w:rStyle w:val="Derived"/>', color: "d02030"},
  {name: "paragraph", paragraph: "EmphasisParagraph", properties: "", color: "d02030"},
  {name: "black reset", paragraph: "EmphasisParagraph", properties: '<w:color w:val="000000"/>', color: "000000"},
  {name: "auto reset", paragraph: "EmphasisParagraph", properties: '<w:color w:val="auto"/>', color: "000000"},
  {name: "bold", paragraph: "", properties: '<w:color w:val="D02030"/><w:b/>', color: "d02030"},
  {name: "cell", paragraph: "", properties: '<w:color w:val="D02030"/>', color: "d02030"}
];
const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const inputFor = (controls = cases) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${controls.map(test => `${test.name === "cell" ? "<w:tbl><w:tr><w:tc>" : ""}<w:p><w:pPr><w:pStyle w:val="${test.paragraph}"/></w:pPr>${run("Before ", '<w:color w:val="000000"/>')}${run("Target&lt;&amp;&gt;", test.properties)}${run(" After", '<w:color w:val="000000"/>')}${run(" bold", '<w:color w:val="000000"/><w:b/>')}</w:p>${test.name === "cell" ? "</w:tc></w:tr></w:tbl>" : ""}`).join("")}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="Emphasis"><w:rPr><w:color w:val="D02030"/></w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="Emphasis"/></w:style><w:style w:type="paragraph" w:styleId="EmphasisParagraph"><w:rPr><w:color w:val="D02030"/></w:rPr></w:style></w:styles>`)
});
const input = inputFor();
for (const route of ["sync", "async", "file", "command"] as const) it(`exports inherited DOCX RGB color and explicit resets (${route})`, async () => {
  const controls = route === "sync" ? cases.filter(test => test.name !== "cell") : route === "file" ? cases : cases.slice(1, 3);
  const input = inputFor(controls);
  const original = input.slice(), args = ["--convert-to", "html", "/input.docx"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    output = files.get("/input.html")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    output = await readFuseFile(fs, "/input.html");
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
  }
  const html = new TextDecoder().decode(output);
  const paragraphs = html.replaceAll('<p style="margin-bottom:0pt;line-height:100%">', "<p>").split("<p>").slice(1).map(part => part.split("</p>")[0]);
  assert.equal(paragraphs.length, controls.length);
  for (const [index, test] of controls.entries()) assert.equal(paragraphs[index], `<span style="color:#000000">Before </span>${test.color ? `<span style="color:#${test.color}">` : ""}${test.name === "bold" ? "<b>" : ""}Target&lt;&amp;&gt;${test.name === "bold" ? "</b>" : ""}${test.color ? "</span>" : ""}<span style="color:#000000"> After</span><span style="color:#000000"><b> bold</b></span>`, test.name);
});

for (const mode of ["cancel", "budget"] as const) it(`preserves the HTML destination and cleans storage on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancelled");
  const saved = new TextEncoder().encode("existing output");
  await writeFuseFile(fs, "/input.docx", input);
  await writeFuseFile(fs, "/input.html", saved);
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {
      controller.abort(reason);
      return target.publish!(...args);
    };
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  }});
  await assert.rejects(runSofficeFileCli(["--convert-to", "html", "/input.docx"], {
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}
  }), error => mode === "cancel" ? error === reason : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
});

it("exports direct RGB color without a styles part", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Before ", "")}${run("Target", '<w:color w:val="D02030"/>')}${run(" After", "")}</w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "html", "/input.docx"], files)).exitCode, 0);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes('<p style="margin-bottom:0pt;line-height:100%">Before <span style="color:#d02030">Target</span> After</p>'));
});
