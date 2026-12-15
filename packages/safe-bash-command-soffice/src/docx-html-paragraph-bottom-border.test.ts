import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
for (const edge of ["bottom", "top"] as const) {
  const border = (color = "FF0000", size = 8) => `<w:pBdr><w:${edge} w:val="single" w:sz="${size}" w:color="${color}" w:space="0"/></w:pBdr>`;
  const none = `<w:pBdr><w:${edge} w:val="none"/></w:pBdr>`;
  const paragraph = (text: string, properties = "", run = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr>${run}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const cases = [
    {name: "absent", properties: "", fill: undefined},
    {name: "none", properties: none, fill: "none"},
    ...[["FF0000", 8], ["0000FF", 24], ["000000", 4]].map(([color, size]) => ({name: String(color), properties: border(String(color), Number(size)), fill: `${Number(size) / 8}pt solid #${color}`})),
    {name: "style", properties: '<w:pStyle w:val="Red"/>', fill: "1pt solid #FF0000"},
    {name: "basedOn", properties: '<w:pStyle w:val="Derived"/>', fill: "3pt solid #0000FF"},
    {name: "style reset", properties: '<w:pStyle w:val="Red"/>' + none, fill: "none"},
    {name: "default", properties: "", defaults: border(), fill: "1pt solid #FF0000"},
    {name: "default reset", properties: none, defaults: border(), fill: "none"},
    {name: "run only", properties: "", run: '<w:bdr w:val="single" w:sz="8" w:color="00FFFF"/>', fill: undefined},
    {name: "nil reset", properties: `<w:pStyle w:val="Red"/><w:pBdr><w:${edge} w:val="nil"/></w:pBdr>`, fill: "none"},
    ...["double", "dashed"].map(style => ({name: style, properties: `<w:pStyle w:val="Red"/><w:pBdr><w:${edge} w:val="${style}" w:sz="8" w:color="FF0000"/></w:pBdr>`, fill: undefined})),
    {name: "spaced", properties: '<w:pStyle w:val="Red"/>' + border().replace('w:space="0"', 'w:space="2"'), fill: undefined},
    {name: "theme", properties: '<w:pStyle w:val="Red"/>' + border().replace('w:color="FF0000"', 'w:color="FF0000" w:themeColor="accent1"'), fill: undefined},
    {name: "other edge", properties: border().replaceAll(`w:${edge}`, "w:left"), fill: undefined},
    {name: "inherited reset", properties: '<w:pStyle w:val="Reset"/>', fill: "none"}
  ];
  const inputFor = (properties: string, defaults = "", run = "") => createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraph("Before", none)}${paragraph("Target", properties, run)}${paragraph("After", none)}</w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Red"><w:pPr>${border()}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Blue"><w:pPr>${border("0000FF", 24)}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Blue"/></w:style><w:style w:type="paragraph" w:styleId="Reset"><w:basedOn w:val="Red"/><w:pPr>${none}</w:pPr></w:style></w:styles>`)
  });

  describe(`DOCX HTML resolved paragraph ${edge} border`, () => {
    for (const route of ["async", "file", "command"] as const) it(`preserves paragraph ownership and explicit resets (${route})`, async () => {
      for (const test of route === "async" ? cases : [cases[5]!, cases[8]!, cases[9]!, cases[10]!]) {
        const input = inputFor(test.properties, "defaults" in test ? test.defaults : "", "run" in test ? test.run : ""), original = input.slice();
        const args = ["--convert-to", "html", "/input.docx"];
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
        const opening = `<p style="margin-bottom:0pt;line-height:100%${test.fill ? `;border-${edge}:${test.fill}` : ""}">`;
        const target = html.slice(html.indexOf("</p>") + 4, html.lastIndexOf("<p"));
        assert.ok(target.trim().startsWith(opening), test.name + ": " + html);
        assert.ok(target.includes("Target"));
        for (const text of ["Before", "After"]) assert.ok(html.includes(`<p style="margin-bottom:0pt;line-height:100%;border-${edge}:none">${text}</p>`));
        assert.equal(html.includes(`border-${edge === "top" ? "bottom" : "top"}:`), false);
        assert.equal(html.includes("border-left:"), false);
        assert.equal(html.includes("border-right:"), false);

      }
    });

    for (const mode of ["cancel", "budget"] as const) it(`preserves the HTML destination and cleans storage on ${mode}`, async () => {
      const input = inputFor(border());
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

    it("keeps storage reads bounded", async context => {
      const reads = context.mock.method(PagedStorage.prototype, "read");
      const files = new Map([["/input.docx", inputFor('<w:pStyle w:val="Derived"/>')]]);
      const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.ok(new TextDecoder().decode(files.get("/input.html")).includes(`border-${edge}:3pt solid #0000FF`));
      assert.ok(reads.mock.calls.length > 0);
      assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
    });
  });

}
