import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const shade = (color: string) => `<w:shd w:val="clear" w:fill="${color}" w:color="auto"/>`;
const reset = shade("auto");
const cases = [
  ...["FFFF00", "00FFFF", "FF00FF"].map(color => ({name: color, paragraph: "", properties: shade(color), color})),
  {name: "plain", paragraph: "", properties: "", color: undefined},
  {name: "character", paragraph: "", properties: '<w:rStyle w:val="Emphasis"/>', color: "FFFF00"},
  {name: "derived", paragraph: "", properties: '<w:rStyle w:val="Derived"/>', color: "FFFF00"},
  {name: "paragraph", paragraph: "EmphasisParagraph", properties: "", color: "FFFF00"},
  {name: "paragraph reset", paragraph: "EmphasisParagraph", properties: reset, color: undefined},
  {name: "bold", paragraph: "", properties: shade("FFFF00") + "<w:b/>", color: "FFFF00"},
  {name: "cell", paragraph: "", properties: shade("FFFF00"), color: "FFFF00"}
];
const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const inputFor = (controls = cases, defaults = "", styleColor = "FFFF00") => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${controls.map(test => `${test.name === "cell" ? "<w:tbl><w:tr><w:tc>" : ""}<w:p><w:pPr><w:pStyle w:val="${test.paragraph}"/></w:pPr>${run("Before ", reset)}${run("Target&lt;&amp;&gt;", test.properties)}${run(" After", reset)}</w:p>${test.name === "cell" ? "</w:tc></w:tr></w:tbl>" : ""}`).join("")}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:rPrDefault><w:rPr>${defaults}</w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Emphasis"><w:rPr>${shade(styleColor)}</w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="Emphasis"/></w:style><w:style w:type="paragraph" w:styleId="EmphasisParagraph"><w:rPr>${shade(styleColor)}</w:rPr></w:style></w:styles>`)
});
const input = inputFor();
for (const route of ["async", "file", "command"] as const) it(`exports inherited DOCX run backgrounds and explicit resets (${route})`, async () => {
  const controls = cases;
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
  for (const [index, test] of controls.entries()) assert.equal(paragraphs[index], `Before ${test.color ? `<span style="background-color:#${test.color}">` : ""}${test.name === "bold" ? "<b>" : ""}Target&lt;&amp;&gt;${test.name === "bold" ? "</b>" : ""}${test.color ? "</span>" : ""} After`, test.name);
});

// Recorded LibreOffice WASM controls: bare nil restores only document defaults.
for (const [name, defaults, paragraph, properties, styleColor, color] of [
  ...["FFFF00", "00FFFF", "FF00FF"].map(color => [color, shade(color), "", '<w:shd w:val="nil"/>', "FFFF00", color] as const),
  ["paragraph override", shade("FFFF00"), "EmphasisParagraph", '<w:shd w:val="nil"/>', "00FFFF", "FFFF00"],
  ["character override", shade("FFFF00"), "", '<w:rStyle w:val="Emphasis"/><w:shd w:val="nil"/>', "00FFFF", "FFFF00"],
  ["paragraph nil", "", "EmphasisParagraph", '<w:shd w:val="nil"/>', "FFFF00", ""],
  ["character nil", "", "", '<w:rStyle w:val="Emphasis"/><w:shd w:val="nil"/>', "FFFF00", ""],
  ["default inherited", shade("FFFF00"), "", "", "FFFF00", "FFFF00"],
  ["nil auto", shade("FFFF00"), "", '<w:shd w:val="nil" w:fill="auto"/>', "FFFF00", ""],
  ["clear auto", shade("FFFF00"), "", reset, "FFFF00", ""],
  ["plain nil", "", "", '<w:shd w:val="nil"/>', "FFFF00", ""],
  ["paragraph inherited", "", "EmphasisParagraph", "", "FFFF00", "FFFF00"],
  ["character inherited", "", "", '<w:rStyle w:val="Emphasis"/>', "FFFF00", "FFFF00"]
] as const) it(`resolves bare nil shading: ${name}`, async () => {
  const input = inputFor([{name, paragraph, properties, color}], defaults, styleColor);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--convert-to", "html", "/input.docx"];
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
  const result = name === "FFFF00" ? await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
  }) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const html = new TextDecoder().decode(await readFuseFile(fs, "/input.html"));
  assert.ok(html.includes(`<p style="margin-bottom:0pt;line-height:100%">Before ${color ? `<span style="background-color:#${color}">Target&lt;&amp;&gt;</span>` : "Target&lt;&amp;&gt;"} After</p>`), html);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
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

for (const clear of [false, true]) it(`exports document-default shading with transparent resets (${clear})`, async () => {
  const input = inputFor([{name: "default", paragraph: "", properties: clear ? reset : "", color: undefined}], shade("FFFF00"));
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes(`<p style="margin-bottom:0pt;line-height:100%">Before ${clear ? "Target&lt;&amp;&gt;" : '<span style="background-color:#FFFF00">Target&lt;&amp;&gt;</span>'} After</p>`));
});

it("streams shaded text without styles through bounded storage reads", async context => {
  const text = "a&amp;".repeat(12000);
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body><w:p>${run(text, shade("00FFFF"))}</w:p></w:body></w:document>`)});
  const reads = context.mock.method(PagedStorage.prototype, "read");
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes(`<span style="background-color:#00FFFF">${text}</span>`));
  assert.ok(reads.mock.calls.length > 0);
  assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
  assert.deepEqual(files.get("/input.docx"), input);
});
