import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const font = (family: string) => `<w:rFonts w:ascii="${family}" w:hAnsi="${family}"/>`;
const cases = [
  ...["Arial", "Courier New", "Cambria", "Calibri", "Times New Roman"].map(family => ({name: family, paragraph: "", properties: font(family), family})),
  {name: "plain", paragraph: "", properties: "", family: undefined},
  {name: "character", paragraph: "", properties: '<w:rStyle w:val="Emphasis"/>', family: "Arial"},
  {name: "derived", paragraph: "", properties: '<w:rStyle w:val="Derived"/>', family: "Arial"},
  {name: "paragraph", paragraph: "EmphasisParagraph", properties: "", family: "Courier New"},
  {name: "paragraph reset", paragraph: "EmphasisParagraph", properties: font("Times New Roman"), family: "Times New Roman"},
  {name: "bold", paragraph: "", properties: font("Arial") + "<w:b/>", family: "Arial"},
  {name: "cell", paragraph: "", properties: font("Arial"), family: "Arial"},
  {name: "default", paragraph: "", properties: "", family: "Courier New"},
  {name: "default reset", paragraph: "", properties: font("Times New Roman"), family: "Times New Roman"}
];
const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const inputFor = (controls = cases, defaults = "") => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${controls.map(test => `${test.name === "cell" ? "<w:tbl><w:tr><w:tc>" : ""}<w:p><w:pPr><w:pStyle w:val="${test.paragraph}"/></w:pPr>${run("Before ", font("Times New Roman"))}${run("Target&lt;&amp;&gt;", test.properties)}${run(" After", font("Times New Roman"))}${run(" bold", font("Times New Roman") + "<w:b/>")}</w:p>${test.name === "cell" ? "</w:tc></w:tr></w:tbl>" : ""}`).join("")}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr>${defaults ? font(defaults) : ""}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Emphasis"><w:rPr>${font("Arial")}</w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="Emphasis"/></w:style><w:style w:type="paragraph" w:styleId="EmphasisParagraph"><w:rPr>${font("Courier New")}</w:rPr></w:style></w:styles>`)
});
const input = inputFor();
for (const route of ["async", "file", "command"] as const) it(`exports inherited DOCX Western families and explicit resets (${route})`, async () => {
  const controls = route === "file" ? cases.filter(test => !test.name.startsWith("default")) : cases.slice(0, 2);
  const input = inputFor(controls);
  const original = input.slice(), args = ["--convert-to", "html", "/input.docx"];
  let output: Uint8Array;
  if (route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(args, files);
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
  for (const [index, test] of controls.entries()) assert.equal(paragraphs[index], `<span style="font-family:&quot;Times New Roman&quot;">Before </span>${test.family ? `<span style="font-family:&quot;${test.family}&quot;">` : ""}${test.name === "bold" ? "<b>" : ""}Target&lt;&amp;&gt;${test.name === "bold" ? "</b>" : ""}${test.family ? "</span>" : ""}<span style="font-family:&quot;Times New Roman&quot;"> After</span><span style="font-family:&quot;Times New Roman&quot;"><b> bold</b></span>`, test.name);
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

for (const test of cases.filter(test => test.name.startsWith("default"))) it(`preserves ${test.name} Western family`, async () => {
  const files = new Map([["/input.docx", inputFor([test], "Courier New")]]);
  assert.equal((await runSofficeCli(["--convert-to", "html", "/input.docx"], files)).exitCode, 0);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes(`<span style="font-family:&quot;${test.family}&quot;">Target&lt;&amp;&gt;</span>`));
});

it("exports direct Western font without a styles part", async () => {
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Before ", "")}${run("Target&lt;&amp;&gt;", font("Courier New"))}${run(" After", "")}</w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "html", "/input.docx"], files)).exitCode, 0);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes('<p style="margin-bottom:0pt;line-height:100%">Before <span style="font-family:&quot;Courier New&quot;">Target&lt;&amp;&gt;</span> After</p>'));
});

it("resolves the Western theme family before writing HTML", async () => {
  const input = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${run("Target", '<w:rFonts w:asciiTheme="minorHAnsi" w:hAnsiTheme="minorHAnsi"/>')}</w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "word/theme/theme1.xml": new TextEncoder().encode('<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme name="Test"><a:minorFont><a:latin typeface="Calibri"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>')
  });
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes('<span style="font-family:&quot;Calibri&quot;">Target</span>'));
});
