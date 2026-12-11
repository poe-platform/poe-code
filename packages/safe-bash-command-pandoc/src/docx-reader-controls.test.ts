import {WD_STYLE_TYPE} from "safe-bash-docx-engine";
import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {Document} from "safe-bash-docx-engine/pandoc-adapter";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";

// Unmodified Apache POI fixtures, revision d0aa8ad5e18dbf1e08021267a460bc9ade83a971:
// https://github.com/apache/poi/tree/d0aa8ad5e18dbf1e08021267a460bc9ade83a971/test-data/document
// License accompanies the fixtures.
const nested = readFileSync(new URL("./fixtures/apache-poi-controls/Bug64561.docx", import.meta.url));
const mixed = readFileSync(new URL("./fixtures/apache-poi-controls/Bug55142.docx", import.meta.url));
const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const para = (text: string) => `<w:p>${run(text)}</w:p>`;

async function documentWithBody(body: string) {
  const model = await Document();
  model.styles.add_style("Source Code", WD_STYLE_TYPE.PARAGRAPH).style_id = "SourceCode";
  model.store.change(model.part.partname.toString(), xml => {
    const container = xml.root.children.find(node => node.localName === "body")!;
    xml.replaceElement(container, `<w:body xmlns:w="${xml.root.namespace}">${body}</w:body>`);
  });
  const chunks: Uint8Array[] = [];
  await model.save({async write(bytes) {chunks.push(bytes.slice());}});
  return Buffer.concat(chunks);
}

it.each(["json", "plain", "html", "markdown"])("retains nested block/inline controls in %s", async to => {
  const original = Uint8Array.from(nested);
  const result = await convert([{bytes: nested}], {from: "docx", to}, {});
  if (result.kind !== "text") throw new Error("Expected text");
  expect(result.text).toContain("Subject");
  expect(result.text.split("Subject")).toHaveLength(2);
  expect(result.diagnostics).toEqual([]);
  expect(nested.equals(original)).toBe(true);
});

it.each(["json", "plain", "html", "markdown"])("retains mixed controls and table cells through %s", async to => {
  const original = Uint8Array.from(mixed);
  const result = await convert([{bytes: mixed}], {from: "docx", to, lossy: to === "markdown"}, {});
  if (result.kind !== "text") throw new Error("Expected text");
  const plain = to === "plain" ? result : await convert([{bytes: encode(result.text)}], {from: to, to: "plain"}, {});
  if (plain.kind !== "text") throw new Error("Expected plain text");
  for (const text of ["Rich-text1 abcdefghi", "Rich-text4 abcdefg", "Plain-text1 abcdefg", "sdt_incell2 abcdefg"]) {
    expect(plain.text).toContain(text);
    expect(plain.text.split(text)).toHaveLength(2);
  }
  expect(result.diagnostics.every(d => d.code === "W_TABLE_LOSS")).toBe(true);
  expect(mixed.equals(original)).toBe(true);
});

it("projects controls exactly like their visible content without flattening nested tables", async () => {
  const body = (wrapped: boolean) => {
    const control = (content: string) => wrapped ? `<w:sdt><w:sdtPr><w:alias w:val="INVISIBLE"/><w:text/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>` : content;
    const table = (content: string) => `<w:tbl><w:tblGrid><w:gridCol w:w="4680"/><w:gridCol w:w="4680"/></w:tblGrid><w:tr><w:tc>${content}</w:tc><w:tc>${para("neighbor")}</w:tc></w:tr></w:tbl>`;
    const rich = '<w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>bold</w:t><w:tab/><w:t>tab</w:t><w:br/><w:t>line</w:t></w:r>';
    return para("before") + control(`<w:p>${run("left")}${control(rich)}${run("right")}</w:p>`) +
      table(control(para("cell-before") + table(control(para("nested"))) + para("cell-after"))) + para("after");
  };
  const bytes = await documentWithBody(body(true)), control = await documentWithBody(body(false));
  const actual = await readDocument({bytes}, {from: "docx"}, {});
  expect(actual.blocks).toEqual((await readDocument({bytes: control}, {from: "docx"}, {})).blocks);
  for (const to of ["json", "plain", "html", "markdown"]) {
    expect(await convert([{bytes}], {from: "docx", to, lossy: true}, {})).toEqual(await convert([{bytes: control}], {from: "docx", to, lossy: true}, {}));
  }
});

it.each(["work", "retained", "depth", "output", "cancel"])("keeps output atomic and source bytes intact on %s failure", async mode => {
  const bytes = Uint8Array.from(nested), original = bytes.slice(), controller = new AbortController();
  if (mode === "cancel") controller.abort();
  const write = vi.fn(async () => {});
  await expect(convertToOutput([{bytes}], {from: "docx", to: "html"}, {
    limits: mode === "work" ? {work: 1} : mode === "retained" ? {retainedBytes: 1} : mode === "depth" ? {xmlDepth: 3} : mode === "output" ? {outputBytes: 1} : {},
    signal: controller.signal, yield: async () => {if (mode === "cancel") controller.abort();},
    output: {write, async close() {}, async abort() {}}
  })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
  expect(write).not.toHaveBeenCalled();
  expect(bytes).toEqual(original);
});

it("retains cached content through the command with fail-if-warnings", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", nested);
  await writeFuseFile(fs, "/result.html", encode("KEEP"));
  let stderr = "";
  const result = await createPandocCommand().execute({command: "pandoc", args: ["--fail-if-warnings", "-f", "docx", "-t", "html", "/input.docx", "-o", "/result.html"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(result.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/result.html"))).toContain("Subject");
  expect(nested.equals(await readFuseFile(fs, "/input.docx"))).toBe(true);
});

it("reads bound cached text without resolving bindings and reports the lost binding once", async () => {
  const bytes = await documentWithBody('<w:sdt><w:sdtPr><w:dataBinding w:xpath="https://example.invalid/private" w:storeItemID="{00000000-0000-0000-0000-000000000000}"/></w:sdtPr>' +
    `<w:sdtContent>${para("cached")}</w:sdtContent></w:sdt>`);
  const resolve = vi.fn(async () => {throw new Error("Must not resolve a binding");});
  const result = await convert([{bytes}], {from: "docx", to: "html"}, {resources: {resolve}});
  expect(resolve).not.toHaveBeenCalled();
  if (result.kind !== "text") throw new Error("Expected HTML");
  expect(result.text).toBe("<p>cached</p>\n");
  expect(result.diagnostics).toEqual([expect.objectContaining({code: "W_RAW_CONTENT", message: expect.stringContaining("stored cached content retained")})]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  await writeFuseFile(fs, "/result.html", encode("KEEP"));
  let stderr = "";
  const status = await createPandocCommand().execute({command: "pandoc", args: ["--fail-if-warnings", "/input.docx", "-o", "/result.html"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(status.exitCode).not.toBe(0);
  expect(stderr).toContain("E_WARNINGS");
  expect(new TextDecoder().decode(await readFuseFile(fs, "/result.html"))).toBe("KEEP");
  expect(bytes.equals(await readFuseFile(fs, "/input.docx"))).toBe(true);
});

it("keeps controls inside hyperlinks and source-code paragraphs in their original scope", async () => {
  const source = '<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:bookmarkEnd w:id="1"/>' +
    '<w:hyperlink w:anchor="target"><w:sdt><w:sdtContent>' + run("linked") + '</w:sdtContent></w:sdt></w:hyperlink></w:p>';
  expect((await readDocument({bytes: await documentWithBody(source)}, {from: "docx"}, {})).blocks).toEqual([
    {t: "Para", c: [{t: "Span", c: [["target", [], []], []]}, {t: "Link", c: [["", [], []], [{t: "Str", c: "linked"}], ["#target", ""]]}]}
  ]);
  const bytes = await documentWithBody('<w:p><w:pPr><w:pStyle w:val="SourceCode"/></w:pPr>' +
    `<w:sdt><w:sdtContent>${run("cached")}</w:sdtContent></w:sdt></w:p>`);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([
    {t: "CodeBlock", c: [["", [], []], "cached"]}
  ]);
});

it("cooperates and cancels while reading many cached controls", async () => {
  const bytes = await documentWithBody(`<w:sdt><w:sdtContent>${para("cached")}</w:sdtContent></w:sdt>`.repeat(300));
  const controller = new AbortController(), write = vi.fn(async () => {});
  await expect(convertToOutput([{bytes}], {from: "docx", to: "html"}, {
    signal: controller.signal, yield: async () => {controller.abort();},
    output: {write, async close() {}, async abort() {}}
  })).rejects.toMatchObject({code: "E_CANCELLED"});
  expect(write).not.toHaveBeenCalled();
});
