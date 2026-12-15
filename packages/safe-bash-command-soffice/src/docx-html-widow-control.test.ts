import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const none = '<w:widowControl w:val="0"/>';
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cases = [
{name: "absent", properties: "", widowControl: undefined},
{name: "empty", properties: "<w:widowControl/>", widowControl: "2"},
...["1", "true", "on", "0", "off", "false"].map(value => ({name: value, properties: `<w:widowControl w:val="${value}"/>`, widowControl: ["1", "true", "on"].includes(value) ? "2" : "1"})),
{name: "style", properties: '<w:pStyle w:val="Break"/>', widowControl: "2"},
{name: "basedOn", properties: '<w:pStyle w:val="Derived"/>', widowControl: "2"},
{name: "style reset", properties: '<w:pStyle w:val="Break"/>' + none, widowControl: "1"},
{name: "default", properties: "", defaults: "<w:widowControl/>", widowControl: "2"},
{name: "default reset", properties: none, defaults: "<w:widowControl/>", widowControl: "1"},
{name: "inherited reset", properties: '<w:pStyle w:val="Reset"/>', widowControl: "1"}
];
const inputFor = (properties: string, defaults = "") => createStoredZipArchive({
"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraph("Before", none)}${paragraph("Target", properties)}${paragraph("After", none)}</w:body></w:document>`),
"word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Break"><w:pPr><w:widowControl/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Break"/></w:style><w:style w:type="paragraph" w:styleId="Reset"><w:basedOn w:val="Break"/><w:pPr>${none}</w:pPr></w:style></w:styles>`)
});

describe("DOCX HTML resolved paragraph widow and orphan protection", () => {
  it("matches recorded WASM HTML for both three-line boundaries and the permitted four-line split", async () => {
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/docx-html-widow-control-flow.json", import.meta.url), "utf8")) as {
      cases: {name: string; parts: Record<string, string>; html: string; sourcePages: string[][]; htmlPages: string[][]}[];
    };
    const paragraphs = (html: string) => {
      const result: {text: string; widows: string; orphans: string; before: string; after: string; inside: string}[] = [];
      const text = (node: DefaultTreeAdapterMap["node"]): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
      const visit = (node: DefaultTreeAdapterMap["node"]) => {
        if ("tagName" in node && node.tagName === "p") {
          const style = Object.fromEntries((node.attrs.find(attr => attr.name === "style")?.value ?? "").split(";").filter(Boolean).map(entry => entry.split(":").map(value => value.trim())));
          result.push({text: text(node), widows: style.widows ?? "1", orphans: style.orphans ?? "1", before: style["page-break-before"] ?? "auto", after: style["page-break-after"] ?? "auto", inside: style["page-break-inside"] ?? "auto"});
        }
        if ("childNodes" in node) node.childNodes.forEach(visit);
      };
      visit(parse(html));
      return result;
    };
    for (const test of fixture.cases) {
      const input = createStoredZipArchive(Object.fromEntries(Object.entries(test.parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
      const files = new Map([["/input.docx", input]]);
      const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      // Recorded oracle renders share page geometry, fonts and spacing. Compare
      // text/ownership and break semantics before that diagnostic normalization.
      assert.deepEqual(paragraphs(new TextDecoder().decode(files.get("/input.html"))), paragraphs(test.html), test.name);
      assert.deepEqual(test.htmlPages, test.sourcePages, test.name);
    }
  });
  for (const route of ["async", "file", "command"] as const) it(`preserves paragraph ownership and explicit resets (${route})`, async () => {
    for (const test of route === "async" ? cases : [cases[1]!, cases[9]!, cases[10]!, cases[12]!]) {
      const input = inputFor(test.properties, "defaults" in test ? test.defaults : ""), original = input.slice();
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
        await fs.destroy();
      }
      const html = new TextDecoder().decode(output);
      const opening = `<p style="margin-bottom:0pt;line-height:100%${test.widowControl ? `;widows:${test.widowControl};orphans:${test.widowControl}` : ""}">`;
      const target = html.slice(html.indexOf("</p>") + 4, html.lastIndexOf("<p"));
      assert.ok(target.trim().startsWith(opening), test.name + ": " + html);
      assert.ok(target.includes("Target"));
      for (const text of ["Before", "After"]) assert.ok(html.includes(`<p style="margin-bottom:0pt;line-height:100%;widows:1;orphans:1">${text}</p>`));
    }
  });

  for (const route of ["file", "command"] as const) for (const mode of ["cancel", "budget", "input budget"] as const) it(`preserves the HTML destination and cleans storage on ${mode} (${route})`, async () => {
    const input = inputFor("<w:widowControl/>");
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
    const args = ["--convert-to", "html", "/input.docx"];
    const limits = mode === "budget" ? {maxOutputBytes: 10} : mode === "input budget" ? {maxInputBytes: 10} : {};
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {
      filesystem, signal: controller.signal, limits, ...sinks
    }) : createSofficeCommand({limits}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args),
      signal: controller.signal, stdin: toByteSource(""), ...sinks
    }), error => mode === "cancel" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.html"]);
    await fs.destroy();
  });

  it("cancels async conversion while reading without replacing the destination", async context => {
    const input = inputFor("<w:widowControl/>"), original = input.slice();
    const saved = new TextEncoder().encode("existing output"), controller = new AbortController(), reason = new Error("cancelled");
    const read = PagedStorage.prototype.read;
    context.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, ...args: Parameters<typeof read>) {
      const bytes = await read.apply(this, args);
      controller.abort(reason);
      return bytes;
    });
    const files = new Map([["/input.docx", input], ["/input.html", saved]]);
    await assert.rejects(runSofficeCli(["--convert-to", "html", "/input.docx"], files, "/", {signal: controller.signal}), error => error === reason);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(files.get("/input.html"), saved);
    assert.deepEqual([...files.keys()], ["/input.docx", "/input.html"]);
  });

  it("keeps storage reads bounded", async context => {
    const reads = context.mock.method(PagedStorage.prototype, "read");
    const files = new Map([["/input.docx", inputFor('<w:pStyle w:val="Derived"/>')]]);
    const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(new TextDecoder().decode(files.get("/input.html")).includes("widows:2;orphans:2"));
    assert.ok(reads.mock.calls.length > 0);
    assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
  });
});
