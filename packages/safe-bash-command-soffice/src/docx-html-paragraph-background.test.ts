import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const shading = (fill: string) => `<w:shd w:val="clear" w:fill="${fill}"/>`;
const paragraph = (text: string, properties = "", run = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:rPr>${run}</w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const cases = [
  {name: "absent", properties: "", fill: undefined},
  ...["FFFF00", "00FFFF", "FFFFFF"].map(fill => ({name: fill, properties: shading(fill), fill: `#${fill}`})),
  {name: "style", properties: '<w:pStyle w:val="Yellow"/>', fill: "#FFFF00"},
  {name: "basedOn", properties: '<w:pStyle w:val="Derived"/>', fill: "#FF00FF"},
  {name: "style reset", properties: '<w:pStyle w:val="Yellow"/>' + shading("auto"), fill: "transparent"},
  {name: "default", properties: "", defaults: shading("FFFF00"), fill: "#FFFF00"},
  {name: "default reset", properties: shading("auto"), defaults: shading("FFFF00"), fill: "transparent"},
  {name: "mixed", properties: shading("FFFF00"), run: shading("00FFFF"), fill: "#FFFF00"},
  {name: "run only", properties: "", run: shading("00FFFF"), fill: undefined},
  {name: "nil reset", properties: '<w:pStyle w:val="Yellow"/><w:shd w:val="nil"/>', fill: "transparent"},
  {name: "inherited reset", properties: '<w:pStyle w:val="Reset"/>', fill: "transparent"},
  {name: "solid foreground", properties: '<w:shd w:val="solid" w:color="00FFFF" w:fill="FFFF00"/>', fill: "#00FFFF"}
];
const inputFor = (properties: string, defaults = "", run = "") => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraph("Before", shading("auto"))}${paragraph("Target", properties, run)}${paragraph("After", shading("auto"))}</w:body></w:document>`),
  "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Yellow"><w:pPr>${shading("FFFF00")}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Magenta"><w:pPr>${shading("FF00FF")}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Magenta"/></w:style><w:style w:type="paragraph" w:styleId="Reset"><w:basedOn w:val="Yellow"/><w:pPr>${shading("auto")}</w:pPr></w:style></w:styles>`)
});

describe("DOCX HTML resolved paragraph background", () => {
  for (const test of cases) it(`preserves synchronous paragraph background (${test.name})`, () => {
    const input = inputFor(test.properties + '<w:keepLines w:val="0"/>', "defaults" in test ? test.defaults : "", ("run" in test ? test.run : "") + '<w:sz w:val="24"/>');
    const original = input.slice(), files = new Map([["/input.docx", input]]);
    const result = runSofficeCliSync(["--headless", "--convert-to", "html", "--outdir", "/output", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    assert.deepEqual([...files.keys()], ["/input.docx", "/output/input.html"]);
    const html = new TextDecoder().decode(files.get("/output/input.html"));
    const target = html.slice(html.indexOf("</p>") + 4, html.lastIndexOf("<p")).trim();
    assert.ok(target.startsWith(`<p style="page-break-inside:auto${test.fill ? `;background-color:${test.fill}` : ""}">`), html);
    assert.ok(target.includes("font-size:12pt"), html);
    assert.ok(target.endsWith(">Target</span></p>"), html);
    for (const text of ["Before", "After"]) assert.ok(html.includes(`<p style="background-color:transparent">${text}</p>`), html);
  });

  for (const route of ["async", "file", "command"] as const) it(`preserves paragraph ownership and transparent resets (${route})`, async () => {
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
      const target = html.slice(html.indexOf("</p>") + 4, html.lastIndexOf("<p")).trim();
      const opening = target.slice(0, target.indexOf(">") + 1);
      assert.ok(opening.startsWith("<p"), html);
      assert.equal(opening.includes("background-color:"), test.fill !== undefined, test.name + ": " + html);
      if (test.fill) assert.ok(opening.includes(`background-color:${test.fill}`), html);
      assert.ok(target.includes("Target"));
      for (const text of ["Before", "After"]) {
        const end = html.indexOf(`>${text}</p>`);
        assert.ok(end >= 0, html);
        assert.ok(html.slice(html.lastIndexOf("<p", end), end).includes("background-color:transparent"), html);
      }
      if ("run" in test) assert.ok(target.includes('background-color:#00FFFF'), html);

    }
  });

  for (const mode of ["cancel", "budget"] as const) it(`preserves the HTML destination and cleans storage on ${mode}`, async () => {
    const input = inputFor(shading("FFFF00"));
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
    assert.ok(new TextDecoder().decode(files.get("/input.html")).includes("background-color:#FF00FF"));
    assert.ok(reads.mock.calls.length > 0);
    assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
  });
});
