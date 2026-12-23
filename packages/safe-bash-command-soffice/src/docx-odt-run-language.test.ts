import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")))), ...elements(root)].filter(node => node.localName === "style");
  function locale(style: XmlElement | undefined, key: string): string | undefined {
    if (!style) return undefined;
    const properties = style.children.find(node => node.localName === "text-properties");
    return (properties && attr(properties, key)) ?? locale(styles.find(node => attr(node, "name") === attr(style, "parent-style-name")), key);
  }
  function* runs(node: XmlElement, language?: string, country?: string): Generator<{text: string; properties: XmlElement; language: string | undefined; country: string | undefined}> {
    const style = styles.find(style => attr(style, "name") === attr(node, "style-name"));
    language = locale(style, "language") ?? language;
    country = locale(style, "country") ?? country;
    if (node.localName === "span" && !node.children.some(child => child.localName === "span")) {
      yield {text: text(node), properties: style!.children.find(node => node.localName === "text-properties")!, language, country};
    } else for (const child of node.children) yield* runs(child, language, country);
  }
  return [...runs(root)];
}
function input(table = false, mode = "caps", language = "tr-TR", inheritance = "direct", decorated = true) {
  const flag = mode === "plain" ? "" : `<w:${mode}/>`;
  const lang = (value: string) => `<w:lang w:val="${value}"/>`;
  const run = (properties: string) => `<w:r><w:rPr>${decorated ? '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:b/><w:i/><w:color w:val="123456"/>' : ""}${flag}${properties}</w:rPr><w:t xml:space="preserve">iı </w:t></w:r>`;
  const inherited = inheritance === "direct" ? lang(language) : '<w:rStyle w:val="Child"/>' + (inheritance === "reset" ? lang("en-US") : "");
  const paragraph = `<w:p>${run(inherited)}${run(lang("en-US"))}${run(inherited)}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Parent"><w:rPr>${lang(language)}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style></w:styles>`)
  });
}
function check(output: Uint8Array, mode = "caps", language = "tr-TR", decorated = true) {
  const runs = inspect(output), turkish = language === "tr-TR";
  assert.equal(runs.map(run => run.text).join(""), "iı iı iı ");
  assert.deepEqual(runs.map(run => run.language), turkish ? ["tr", "en", "tr"] : runs.map(() => "en"));
  assert.deepEqual(runs.map(run => run.country), turkish ? ["TR", "US", "TR"] : runs.map(() => "US"));
  for (const {properties} of runs) {
    assert.equal(attr(properties, "text-transform"), mode === "caps" ? "uppercase" : undefined);
    assert.equal(attr(properties, "font-variant"), mode === "smallCaps" ? "small-caps" : undefined);
    if (decorated) for (const [key, value] of [["font-family", "Arial"], ["font-size", "12pt"], ["font-weight", "bold"], ["font-style", "italic"], ["color", "#123456"]]) assert.equal(attr(properties, key!), value);
  }
}

// LibreOffice WASM 2.7.2 keeps the editable iı and applies the run locale to its
// case map: Turkish caps/small caps display İI, while English displays II.
for (const table of [false, true]) for (const mode of ["caps", "smallCaps", "plain"]) for (const language of ["tr-TR", "en-US"])
for (const inheritance of mode === "plain" ? ["direct"] : ["direct", "inherited", "reset"])
it(`retains ${language} ${mode} ${inheritance} language in ${table ? "cells" : "body"}`, async () => {
  const source = input(table, mode, language, inheritance), original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/source.odt")!, mode, inheritance === "reset" ? "en-US" : language);
  assert.deepEqual(source, original);
});

it("retains language when a plain run has no other formatting", async () => {
  const files = new Map([["/source.docx", input(false, "plain", "tr-TR", "direct", false)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/source.odt")!, "plain", "tr-TR", false);
});

for (const route of ["file", "command"] as const) for (const failure of [undefined, "input limit", "output limit", "cancel"] as const)
it(`preserves run language and atomic output through ${route} (${failure ?? "success"})`, async () => {
  const fs = createMemoryFuseFileSystem(), source = input(true, "smallCaps", "tr-TR", "inherited"), sentinel = encode("previous"), controller = new AbortController(), cancelled = new Error("cancelled");
  let chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, stream: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => {
      if (failure === "cancel") controller.abort(cancelled);
      return target.publish!(parent, name, (async function* () {for await (const bytes of stream) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", sentinel);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const limits = failure === "input limit" ? {maxInputBytes: 10} : failure === "output limit" ? {maxOutputBytes: 100} : {};
    const stdout = {async write() {}}, stderr = {async write() {}};
    const run = () => route === "file" ? runSofficeFileCli(args, {filesystem, stdout, stderr, signal: controller.signal, limits}) : createSofficeCommand({limits}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr
    });
    if (failure) {
      await assert.rejects(async () => await run(), error => failure === "cancel" ? error === cancelled : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), sentinel);
    } else {
      assert.equal((await run()).exitCode, 0);
      check(await readFuseFile(fs, "/source.odt"), "smallCaps");
      assert.ok(chunks);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("resolves defaults, paragraph and character language chains without using script-specific languages", async () => {
  const run = (properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t>iı</w:t></w:r>`;
  const paragraph = (style = "", properties = "") => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${run(properties)}</w:p>`;
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${paragraph()}${paragraph("ParagraphChild")}${paragraph("ParagraphChild", '<w:rStyle w:val="EnglishChild"/>')}${paragraph("ParagraphChild", '<w:rStyle w:val="EnglishChild"/><w:lang w:val="tr-TR"/>')}${paragraph("ParagraphChild", '<w:lang w:eastAsia="en-US" w:bidi="en-US"/>')}${paragraph()}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>
      <w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="en-US"/></w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="paragraph" w:styleId="ParagraphParent"><w:rPr><w:lang w:val="tr-TR"/></w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="ParagraphParent"/></w:style>
      <w:style w:type="character" w:styleId="Turkish"><w:rPr><w:lang w:val="tr-TR"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="English"><w:basedOn w:val="Turkish"/><w:rPr><w:lang w:val="en-US"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="EnglishChild"><w:basedOn w:val="English"/></w:style>
    </w:styles>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(run => run.text), Array(6).fill("iı"));
  assert.deepEqual(runs.map(run => run.language), ["en", "tr", "en", "tr", "tr", "en"]);
  assert.deepEqual(runs.map(run => run.country), ["US", "TR", "US", "TR", "TR", "US"]);
});
