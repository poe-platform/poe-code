import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const cases = [
  {name: "plain", paragraph: "", properties: "", italic: false},
  {name: "direct", paragraph: "", properties: "<w:i/>", italic: true},
  {name: "direct off", paragraph: "", properties: '<w:i w:val="0"/>', italic: false},
  {name: "character", paragraph: "", properties: '<w:rStyle w:val="Emphasis"/>', italic: true},
  {name: "derived character", paragraph: "", properties: '<w:rStyle w:val="Derived"/>', italic: true},
  {name: "paragraph", paragraph: "EmphasisParagraph", properties: "", italic: true},
  {name: "paragraph reset", paragraph: "EmphasisParagraph", properties: '<w:i w:val="0"/>', italic: false},
  {name: "cross-layer toggle", paragraph: "EmphasisParagraph", properties: '<w:rStyle w:val="Emphasis"/>', italic: false}
];
const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const input = createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${cases.map(test => `<w:p><w:pPr><w:pStyle w:val="${test.paragraph}"/></w:pPr>${run("Before ", '<w:i w:val="0"/>')}${run("Target&lt;&amp;&gt;", test.properties)}${run(" After", '<w:i w:val="0"/>')}${run(" bold", '<w:i w:val="0"/><w:b/>')}</w:p>`).join("")}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="Emphasis"><w:rPr><w:i/></w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="Emphasis"/></w:style><w:style w:type="paragraph" w:styleId="EmphasisParagraph"><w:rPr><w:i/></w:rPr></w:style></w:styles>`)
});
for (const route of ["sync", "async", "file", "command"] as const) it(`exports inherited DOCX italic and explicit resets (${route})`, async () => {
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
  assert.equal(paragraphs.length, cases.length);
  for (const [index, test] of cases.entries()) assert.equal(paragraphs[index], `Before ${test.italic ? "<i>" : ""}Target&lt;&amp;&gt;${test.italic ? "</i>" : ""} After<b> bold</b>`, test.name);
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

it("keeps buffered italic offsets aligned after trimming individual lines", () => {
  const bytes = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${run("  Before  ", "")}<w:r><w:br/></w:r>${run("  Target  ", "<w:i/>")}<w:r><w:br/></w:r>${run("  After  ", "")}</w:p></w:body></w:document>`)});
  const files = new Map([["/input.docx", bytes]]);
  assert.equal(runSofficeCliSync(["--convert-to", "html", "/input.docx"], files).exitCode, 0);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes("<p>Before\n<i>Target</i>\nAfter</p>"));
});
