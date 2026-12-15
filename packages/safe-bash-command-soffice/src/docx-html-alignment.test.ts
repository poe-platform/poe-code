import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const jc = (value: string) => `<w:jc w:val="${value}"/>`;
const cases = [
  {name: "plain", properties: "", alignment: "left"},
  ...["left", "center", "right", "both"].map(value => ({name: value, properties: jc(value), alignment: value === "both" ? "justify" : value})),
  {name: "style", properties: '<w:pStyle w:val="Centered"/>', alignment: "center"},
  {name: "basedOn", properties: '<w:pStyle w:val="Derived"/>', alignment: "right"},
  {name: "reset", properties: '<w:pStyle w:val="Centered"/>' + jc("left"), alignment: "left"},
  {name: "cell", properties: jc("center"), alignment: "center"}
];
const paragraph = (text: string, properties: string) => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const inputFor = (controls = cases, defaults = "", styles = true) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${controls.map(test => paragraph("Before", jc("left")) + (test.name === "cell" ? "<w:tbl><w:tr><w:tc>" : "") + paragraph(test.name, test.properties) + (test.name === "cell" ? paragraph("Cell reset", jc("left")) + "</w:tc></w:tr></w:tbl>" : "") + paragraph("After", jc("left"))).join("")}</w:body></w:document>`),
  ...(styles ? {"word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Centered"><w:pPr>${jc("center")}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Right"><w:pPr>${jc("right")}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Right"/></w:style></w:styles>`)} : {})
});
const input = inputFor();
for (const route of ["async", "file", "command"] as const) it(`exports resolved DOCX paragraph alignment and explicit resets (${route})`, async () => {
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
  for (const test of controls) assert.ok(html.includes(`<p${test.name === "cell" ? ` style="text-align:${test.alignment}"` : ` style="${test.alignment === "left" ? "" : `text-align:${test.alignment};`}margin-bottom:0pt;line-height:100%"`}>${test.name}</p>`), test.name + ": " + html);
  assert.equal(html.split('<p style="margin-bottom:0pt;line-height:100%">Before</p>').length - 1, controls.length);
  assert.equal(html.split('<p style="margin-bottom:0pt;line-height:100%">After</p>').length - 1, controls.length);
  assert.ok(html.includes('<td><p style="text-align:center">cell</p><p>Cell reset</p></td>'));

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

for (const clear of [false, true]) it(`resolves document-default alignment with left resets (${clear})`, async () => {
  const input = inputFor([{name: "default", properties: clear ? jc("left") : "", alignment: "right"}], jc("right"));
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const html = new TextDecoder().decode(files.get("/input.html"));
  assert.ok(html.includes(clear ? '<p style="margin-bottom:0pt;line-height:100%">default</p>' : '<p style="text-align:right;margin-bottom:0pt;line-height:100%">default</p>'));
  assert.ok(html.includes('<p style="margin-bottom:0pt;line-height:100%">Before</p>'));
  assert.ok(html.includes('<p style="margin-bottom:0pt;line-height:100%">After</p>'));
});

it("resolves direct alignment without styles using bounded storage reads", async context => {
  const input = inputFor([{name: "center", properties: jc("center"), alignment: "center"}], "", false);
  const reads = context.mock.method(PagedStorage.prototype, "read");
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.ok(new TextDecoder().decode(files.get("/input.html")).includes('<p style="text-align:center;margin-bottom:0pt;line-height:100%">center</p>'));
  assert.ok(reads.mock.calls.length > 0);
  assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
  assert.deepEqual(files.get("/input.docx"), input);
});
