import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

describe("DOCX HTML spacing before paragraphs", () => {
  const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const spacing = (value: string) => `<w:spacing w:before="${value}"/>`;
  const cases = [
    {name: "plain", properties: "", points: ""},
    ...["0", "720", "1440"].map(value => ({name: value, properties: spacing(value), points: String(Number(value) / 20)})),
    {name: "style", properties: '<w:pStyle w:val="Spaced"/>', points: "36"},
    {name: "basedOn", properties: '<w:pStyle w:val="Derived"/>', points: "72"},
    {name: "reset", properties: '<w:pStyle w:val="Spaced"/>' + spacing("0"), points: "0"},
    {name: "other edge", properties: '<w:spacing w:after="1440"/>', points: ""}
  ];
  const paragraph = (text: string, properties: string) => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const inputFor = (controls = cases, defaults = "", styles = true) => createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${controls.map(test => paragraph("Before", spacing("0")) + paragraph(test.name, test.properties) + paragraph("After", spacing("0"))).join("")}</w:body></w:document>`),
    ...(styles ? {"word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Spaced"><w:pPr>${spacing("720")}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="LargeGap"><w:pPr>${spacing("1440")}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="LargeGap"/></w:style></w:styles>`)} : {})
  });
  const input = inputFor();
  for (const route of ["async", "file", "command"] as const) it(`exports resolved DOCX paragraph spacing before and explicit resets (${route})`, async () => {
    const controls = route === "async" ? cases : [cases[2]!];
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
    for (const test of controls) assert.ok(html.includes(`<p style="${test.points === "" ? "" : `margin-top:${test.points}pt;`}margin-bottom:${test.name === "other edge" ? "72" : "0"}pt;line-height:100%">${test.name}</p>`), test.name + ": " + html);
    assert.equal(html.split('<p style="margin-top:0pt;margin-bottom:0pt;line-height:100%">Before</p>').length - 1, controls.length);
    assert.equal(html.split('<p style="margin-top:0pt;margin-bottom:0pt;line-height:100%">After</p>').length - 1, controls.length);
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

  for (const clear of [false, true]) it(`resolves document-default spacing before with zero resets (${clear})`, async () => {
    const input = inputFor([{name: "default", properties: clear ? spacing("0") : "", points: "72"}], spacing("1440"));
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const html = new TextDecoder().decode(files.get("/input.html"));
    assert.ok(html.includes(clear ? '<p style="margin-top:0pt;margin-bottom:0pt;line-height:100%">default</p>' : `<p style="margin-top:72pt;margin-bottom:0pt;line-height:100%">default</p>`));
    assert.ok(html.includes('<p style="margin-top:0pt;margin-bottom:0pt;line-height:100%">Before</p>'));
    assert.ok(html.includes('<p style="margin-top:0pt;margin-bottom:0pt;line-height:100%">After</p>'));
  });

  it("resolves direct spacing before without styles using bounded storage reads", async context => {
    const input = inputFor([{name: "direct", properties: spacing("720"), points: "36"}], "", false);
    const reads = context.mock.method(PagedStorage.prototype, "read");
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(new TextDecoder().decode(files.get("/input.html")).includes(`<p style="margin-top:36pt;margin-bottom:0pt;line-height:100%">direct</p>`));
    assert.ok(reads.mock.calls.length > 0);
    assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
    assert.deepEqual(files.get("/input.docx"), input);
  });

  it("owns only body paragraph top spacing and preserves other formatting", async () => {
    const input = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraph("Combined", '<w:jc w:val="right"/><w:ind w:left="240"/>' + '<w:spacing w:before="721" w:after="1440" w:line="480"/>')}<w:tbl><w:tr><w:tc>${paragraph("Cell", spacing("720"))}</w:tc></w:tr></w:tbl></w:body></w:document>`)
    });
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const html = new TextDecoder().decode(files.get("/input.html"));
    assert.ok(html.includes('<p style="text-align:right;margin-left:12pt;margin-top:36.05pt;margin-bottom:72pt;line-height:200%">Combined</p>'));
    assert.ok(html.includes('<td><p>Cell</p></td>'));
  });

});
