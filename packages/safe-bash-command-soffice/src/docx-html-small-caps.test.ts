import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const cases = [
  {name: "plain", paragraph: "", properties: "", small: false},
  {name: "direct", paragraph: "", properties: "<w:smallCaps/>", small: true},
  {name: "character", paragraph: "", properties: '<w:rStyle w:val="Small"/>', small: true},
  {name: "derived character", paragraph: "", properties: '<w:rStyle w:val="Derived"/>', small: true},
  {name: "paragraph", paragraph: "SmallParagraph", properties: "", small: true},
  {name: "derived paragraph", paragraph: "DerivedParagraph", properties: "", small: true},
  {name: "cell", paragraph: "", properties: "<w:smallCaps/>", small: true},
  {name: "bold", paragraph: "", properties: "<w:smallCaps/><w:b/>", small: true},
  ...["false", "0", "off"].flatMap(value => [
    {name: `direct ${value}`, paragraph: "", properties: `<w:smallCaps w:val="${value}"/>`, small: false},
    {name: `paragraph reset ${value}`, paragraph: "SmallParagraph", properties: `<w:smallCaps w:val="${value}"/>`, small: false},
    {name: `character reset ${value}`, paragraph: "", properties: `<w:rStyle w:val="Derived"/><w:smallCaps w:val="${value}"/>`, small: false}
  ])
];
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const inputFor = (controls = cases, text = "Target&lt;&amp;&gt;") => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${controls.map(test => `${test.name === "cell" ? "<w:tbl><w:tr><w:tc>" : ""}<w:p><w:pPr><w:pStyle w:val="${test.paragraph}"/></w:pPr>${run("Before ", '<w:smallCaps w:val="0"/>')}${run(text, test.properties)}${run(" After", '<w:smallCaps w:val="0"/>')}</w:p>${test.name === "cell" ? "</w:tc></w:tr></w:tbl>" : ""}`).join("")}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:style w:type="character" w:styleId="Small"><w:rPr><w:smallCaps/></w:rPr></w:style><w:style w:type="character" w:styleId="Derived"><w:basedOn w:val="Small"/></w:style><w:style w:type="paragraph" w:styleId="SmallParagraph"><w:rPr><w:smallCaps/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="DerivedParagraph"><w:basedOn w:val="SmallParagraph"/></w:style></w:styles>`)
});
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const route of ["command", "file"] as const) it(`preserves DOCX small caps and off overrides in HTML (${route})`, async () => {
  const controls = route === "command" ? cases : [cases[7]!, cases[9]!];
  const input = inputFor(controls), original = input.slice(), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "html", "/input.docx"];
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
  });
  assert.equal(result.exitCode, 0);
  const html = new TextDecoder().decode(await readFuseFile(fs, "/input.html"));
  const paragraphs = html.split("</p>").slice(0, -1).map(part => part.slice(part.lastIndexOf(">Before ") + 1));
  assert.deepEqual(paragraphs, controls.map(test => `Before ${test.small ? '<span style="font-variant:small-caps">' : ""}${test.name === "bold" ? "<b>" : ""}Target&lt;&amp;&gt;${test.name === "bold" ? "</b>" : ""}${test.small ? "</span>" : ""} After`));
  if (route === "command") assert.ok(html.includes('<td><p>Before <span style="font-variant:small-caps">Target&lt;&amp;&gt;</span> After</p></td>'));
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
});

for (const mode of ["cancel", "budget"] as const) it(`keeps small-cap HTML publication atomic on ${mode}`, async () => {
  const input = inputFor([cases[1]!]), fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancelled");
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
    filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: 10} : {}, ...sinks
  }), error => mode === "cancel" ? error === reason : error instanceof RangeError);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
});

it("streams small-cap text through bounded storage reads without changing case", async context => {
  const text = "Target&amp;".repeat(8000), input = inputFor([cases[1]!], text), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input);
  const reads = context.mock.method(PagedStorage.prototype, "read");
  const result = await runSofficeFileCli(["--convert-to", "html", "/input.docx"], {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  assert.ok(new TextDecoder().decode(await readFuseFile(fs, "/input.html")).includes(`<span style="font-variant:small-caps">${text}</span>`));
  assert.ok(reads.mock.calls.length > 0);
  assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
});
