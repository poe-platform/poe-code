import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const spacing = (line: number, rule = "auto") => `<w:spacing w:line="${line}" w:lineRule="${rule}"/>`;
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cases = [
  {name: "absent", properties: "", height: "100%"},
  ...[240, 360, 480, 276].map(line => ({name: String(line), properties: spacing(line), height: `${line * 100 / 240}%`})),
  {name: "style", properties: '<w:pStyle w:val="Spaced"/>', height: "150%"},
  {name: "basedOn", properties: '<w:pStyle w:val="Derived"/>', height: "200%"},
  {name: "style reset", properties: '<w:pStyle w:val="Spaced"/>' + spacing(240), height: "100%"},
  {name: "default", properties: "", defaults: spacing(480), height: "200%"},
  {name: "default reset", properties: spacing(240), defaults: spacing(480), height: "100%"},
  ...[720, 960].map(line => ({name: `minimum ${line}`, properties: spacing(line, "atLeast"), height: `${line / 20}pt`})),
  {name: "minimum style", properties: '<w:pStyle w:val="Minimum"/>', height: "36pt"},
  {name: "minimum basedOn", properties: '<w:pStyle w:val="MinimumDerived"/>', height: "48pt"},
  {name: "minimum default", properties: "", defaults: spacing(960, "atLeast"), height: "48pt"},
  {name: "minimum style reset", properties: '<w:pStyle w:val="Minimum"/>' + spacing(240), height: "100%"},
  {name: "minimum default reset", properties: spacing(240), defaults: spacing(960, "atLeast"), height: "100%"}
];
const inputFor = (properties: string, defaults = "", styles = true) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraph("Before", spacing(240))}${paragraph("Target", properties)}${paragraph("After", spacing(240))}<w:tbl><w:tr><w:tc>${paragraph("Cell", spacing(480))}</w:tc></w:tr></w:tbl></w:body></w:document>`),
  ...(styles ? {"word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Spaced"><w:pPr>${spacing(360)}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Double"><w:pPr>${spacing(480)}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Double"/></w:style><w:style w:type="paragraph" w:styleId="Minimum"><w:pPr>${spacing(720, "atLeast")}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="MinimumLarge"><w:pPr>${spacing(960, "atLeast")}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="MinimumDerived"><w:basedOn w:val="MinimumLarge"/></w:style></w:styles>`)} : {})
});

describe("DOCX HTML resolved line spacing", () => {
  for (const route of ["async", "file", "command"] as const) it(`preserves resolved spacing and single resets (${route})`, async () => {
    for (const test of route === "async" ? cases : [cases[6]!, cases[9]!, cases[13]!, cases[16]!]) {
      const input = inputFor(test.properties, test.defaults), original = input.slice();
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
      assert.ok(html.includes(`<p style="margin-bottom:0pt;line-height:${test.height}">Target</p>`), test.name + ": " + html);
      for (const text of ["Before", "After"]) assert.ok(html.includes(`<p style="margin-bottom:0pt;line-height:100%">${text}</p>`));
      assert.ok(html.includes("<td><p>Cell</p></td>"));
    }
  });

  for (const mode of ["cancel", "budget"] as const) it(`preserves the HTML destination and cleans storage on ${mode}`, async () => {
    const input = inputFor(spacing(960, "atLeast"));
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

  it("uses bounded reads without styles and preserves other formatting", async context => {
    const input = inputFor('<w:jc w:val="right"/><w:ind w:left="240"/><w:spacing w:before="120" w:after="240" w:line="725" w:lineRule="atLeast"/>', "", false);
    const reads = context.mock.method(PagedStorage.prototype, "read");
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(new TextDecoder().decode(files.get("/input.html")).includes('<p style="text-align:right;margin-left:12pt;margin-top:6pt;margin-bottom:12pt;line-height:36.25pt">Target</p>'));
    assert.ok(reads.mock.calls.length > 0);
    assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
  });

  it("does not export exact spacing as minimum or proportional", async () => {
    const files = new Map([["/input.docx", inputFor(spacing(480, "exact"))]]);
    const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(new TextDecoder().decode(files.get("/input.html")).includes('<p style="margin-bottom:0pt">Target</p>'));
  });
});
