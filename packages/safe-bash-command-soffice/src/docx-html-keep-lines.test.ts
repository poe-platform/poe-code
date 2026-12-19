import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readFileSync } from "node:fs";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import { createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const namespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const none = '<w:keepLines w:val="0"/>';
const paragraph = (text: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cases = [
{name: "absent", properties: "", keepLines: undefined},
{name: "empty", properties: "<w:keepLines/>", keepLines: "avoid"},
...["1", "true", "on", "0", "off", "false"].map(value => ({name: value, properties: `<w:keepLines w:val="${value}"/>`, keepLines: ["1", "true", "on"].includes(value) ? "avoid" : "auto"})),
{name: "style", properties: '<w:pStyle w:val="Break"/>', keepLines: "avoid"},
{name: "basedOn", properties: '<w:pStyle w:val="Derived"/>', keepLines: "avoid"},
{name: "style reset", properties: '<w:pStyle w:val="Break"/>' + none, keepLines: "auto"},
{name: "default", properties: "", defaults: "<w:keepLines/>", keepLines: "avoid"},
{name: "default reset", properties: none, defaults: "<w:keepLines/>", keepLines: "auto"},
{name: "inherited reset", properties: '<w:pStyle w:val="Reset"/>', keepLines: "auto"},
{name: "default style", properties: "", styles: '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:basedOn w:val="Derived"/></w:style>', keepLines: "avoid"},
{name: "default style reset", properties: none, styles: '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:basedOn w:val="Derived"/></w:style>', keepLines: "auto"}
];
const inputFor = (properties: string, defaults = "", styles = "") => createStoredZipArchive({
"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${namespace}"><w:body>${paragraph("Before", none)}${paragraph("Target", properties)}${paragraph("After", none)}</w:body></w:document>`),
"word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${namespace}"><w:docDefaults><w:pPrDefault><w:pPr>${defaults}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Break"><w:pPr><w:keepLines/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Derived"><w:basedOn w:val="Break"/></w:style><w:style w:type="paragraph" w:styleId="Reset"><w:basedOn w:val="Break"/><w:pPr>${none}</w:pPr></w:style>${styles}</w:styles>`)
});

const paragraphs = (html: string) => {
  const result: {text: string; before: string; after: string; inside: string | undefined}[] = [];
  const text = (node: DefaultTreeAdapterMap["node"]): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
  const visit = (node: DefaultTreeAdapterMap["node"]) => {
    if ("tagName" in node && node.tagName === "p") {
      const style = Object.fromEntries((node.attrs.find(attr => attr.name === "style")?.value ?? "").split(";").filter(Boolean).map(entry => entry.split(":").map(value => value.trim())));
      result.push({text: text(node), before: style["page-break-before"] ?? "auto", after: style["page-break-after"] ?? "auto", inside: style["page-break-inside"]});
    }
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parse(html));
  return result;
};

describe("DOCX HTML resolved paragraph keep-lines-together", () => {
  it("matches the recorded WASM page-boundary HTML without adding forced breaks", async () => {
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/docx-html-keep-lines-flow.json", import.meta.url), "utf8")) as {
      cases: {keep: boolean; parts: Record<string, string>; html: string}[];
    };
    for (const test of fixture.cases) {
      const input = createStoredZipArchive(Object.fromEntries(Object.entries(test.parts).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
      const files = new Map([["/input.docx", input]]);
      const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
      assert.equal(result.exitCode, 0, result.stderr);
      // The oracle used identical page geometry, fonts and spacing for both inputs.
      // Compare paragraph text/order and break semantics before that normalization.
      const [actual, expected] = [new TextDecoder().decode(files.get("/input.html")), test.html]
        .map(html => paragraphs(html).map(paragraph => ({...paragraph, inside: paragraph.inside ?? "auto"})));
      assert.deepEqual(actual, expected, `keepLines=${test.keep}`);
    }
  });
  for (const route of ["sync", "async", "file", "command"] as const) it(`preserves paragraph ownership and explicit resets (${route})`, async () => {
    for (const test of route === "sync" || route === "async" ? cases : [cases[1]!, cases[9]!, cases[10]!, cases[12]!]) {
      const input = inputFor(test.properties, "defaults" in test ? test.defaults : "", "styles" in test ? test.styles : ""), original = input.slice();
      const args = ["--convert-to", "html", "/input.docx"];
      let output: Uint8Array;
      if (route === "sync" || route === "async") {
        const files = new Map([["/input.docx", input]]);
        const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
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
      assert.deepEqual(paragraphs(new TextDecoder().decode(output)), [
        {text: "Before", before: "auto", after: "auto", inside: "auto"},
        {text: "Target", before: "auto", after: "auto", inside: test.keepLines},
        {text: "After", before: "auto", after: "auto", inside: "auto"}
      ], test.name);
    }
  });

  for (const route of ["file", "command"] as const) for (const mode of ["cancel", "budget", "input budget"] as const) it(`preserves the HTML destination and cleans storage on ${mode} (${route})`, async () => {
    const input = inputFor("<w:keepLines/>");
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
    const input = inputFor("<w:keepLines/>"), original = input.slice();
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

  it("rejects cyclic synchronous styles without replacing the HTML destination", () => {
    const input = inputFor('<w:pStyle w:val="Cycle"/>', "", '<w:style w:type="paragraph" w:styleId="Cycle"><w:basedOn w:val="Cycle"/><w:pPr><w:keepLines/></w:pPr></w:style>');
    const original = input.slice(), saved = new TextEncoder().encode("existing output");
    const files = new Map([["/input.docx", input], ["/input.html", saved]]);
    const result = runSofficeCliSync(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("Invalid DOCX style inheritance cycle"), result.stderr);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(files.get("/input.html"), saved);
  });

  it("keeps storage reads bounded", async context => {
    const reads = context.mock.method(PagedStorage.prototype, "read");
    const files = new Map([["/input.docx", inputFor('<w:pStyle w:val="Derived"/>')]]);
    const result = await runSofficeCli(["--convert-to", "html", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.ok(new TextDecoder().decode(files.get("/input.html")).includes("page-break-inside:avoid"));
    assert.ok(reads.mock.calls.length > 0);
    assert.ok(reads.mock.calls.every(call => call.arguments[1] <= 65536));
  });
});
