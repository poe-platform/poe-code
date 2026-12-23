import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./docx-odt-complex-tags-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

function inspect(output: Uint8Array, channel = "complex") {
  const suffix = channel === "western" ? "" : `-${channel}`;
  const parts = readZipArchiveEntries(output), root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")))), ...elements(root)].filter(node => node.localName === "style");
  function properties(style: XmlElement | undefined): Record<string, string> {
    if (!style) return {};
    const parent = attr(style, "parent-style-name"), own = style.children.find(node => node.localName === "text-properties");
    const result = parent ? properties(styles.find(node => attr(node, "name") === parent)) : {};
    // Each authored locale replaces the parent's locale as a whole in Writer.
    if (own && (attr(own, `language${suffix}`) || attr(own, `rfc-language-tag${suffix}`))) {
      for (const name of [`language${suffix}`, `country${suffix}`, `script${suffix}`, `rfc-language-tag${suffix}`]) delete result[name];
    }
    for (const attribute of own?.attributes ?? []) result[attribute.localName] = attribute.value;
    return result;
  }
  const runs: {text: string; tag: string | undefined}[] = [];
  function visit(node: XmlElement, inherited: Record<string, string> = {}) {
    const styleName = attr(node, "style-name"), own = properties(styles.find(style => attr(style, "name") === styleName));
    const active = {...inherited, ...own};
    if (own[`language${suffix}`] || own[`rfc-language-tag${suffix}`]) {
      for (const name of [`script${suffix}`, `country${suffix}`, `rfc-language-tag${suffix}`]) if (!own[name]) delete active[name];
    }
    const tag = active[`rfc-language-tag${suffix}`] ?? (active[`language${suffix}`] ? [active[`language${suffix}`], active[`script${suffix}`], active[`country${suffix}`] === "none" ? undefined : active[`country${suffix}`]].filter(Boolean).join("-") : undefined);
    function append(text: string) {
      if (!text) return;
      const last = runs.at(-1);
      if (last && last.tag === tag) last.text += text;
      else runs.push({text, tag});
    }
    for (const part of node.content) {
      if (part.kind === "text") append(part.text);
      else if (part.kind === "element") {
        if (part.localName === "s") append(" ".repeat(Number(attr(part, "c") ?? 1)));
        else visit(part, active);
      }
    }
  }
  visit([...elements(root)].find(node => node.localName === "body")!);
  return {runs, parts, styles};
}

function input(language: string, placement: string, table = false) {
  const lang = (value: string) => `<w:lang w:val="tr-TR" w:eastAsia="ja-JP" w:bidi="${value}"/>`;
  const inherited = placement === "inherited";
  const selected = inherited ? '<w:rStyle w:val="Child"/>' : placement === "default" || placement === "paragraph" ? "" : lang(language);
  const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const paragraph = `<w:p>${placement === "paragraph" ? '<w:pPr><w:pStyle w:val="ParagraphChild"/></w:pPr>' : ""}${run("Before idi ", selected)}${run("istanbul", (inherited ? selected : "") + lang("hi-IN"))}${run(" after.", selected)}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>
      <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${lang(placement === "default" ? language : "hi-IN")}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="character" w:styleId="Parent"><w:rPr>${lang(language)}</w:rPr></w:style>
      <w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>
      <w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr>${lang(language)}</w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="Paragraph"/></w:style>
    </w:styles>`),
    "docProps/core.xml": encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:language>de-DE</dc:language></cp:coreProperties>')
  });
}
function check(output: Uint8Array, tag: string) {
  const {runs, parts, styles} = inspect(output);
  assert.deepEqual(inspect(output, "asian").runs, [{text: "Before idi istanbul after.", tag: "ja-JP"}]);
  assert.deepEqual(inspect(output, "western").runs, [{text: "Before idi istanbul after.", tag: "tr-TR"}]);
  assert.deepEqual(runs, [{text: "Before idi ", tag}, {text: "istanbul", tag: "hi-IN"}, {text: " after.", tag}]);
  const metadata = parseXml(decode(parts.get("meta.xml")), {retainContent: true});
  assert.equal([...elements(metadata)].find(node => node.localName === "language")?.text, "de-DE");
  for (const style of styles) for (const node of style.children) {
    if (attr(node, "language")) assert.equal(attr(node, "language"), "tr");
    if (attr(node, "country")) assert.equal(attr(node, "country"), "TR");
    if (attr(node, "language-asian")) assert.equal(attr(node, "language-asian"), "ja");
  }
}

for (const {input: language, tag} of reference.cases) for (const placement of ["direct", "inherited", "default", "paragraph"])
it(`preserves complex-script ${language} through ${placement} with a Hindi reset`, async () => {
  const source = input(language, placement), original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/source.odt")!, tag);
  assert.deepEqual(source, original);
});

for (const route of ["file", "command"] as const) for (const failure of [undefined, "input", "output", "cancel"] as const)
it(`preserves complex-script tags and atomic ${route} output (${failure ?? "success"})`, async () => {
  const fs = createMemoryFuseFileSystem(), source = input("ks-Arab-IN", "inherited", true), sentinel = encode("previous");
  const controller = new AbortController(), cancelled = new Error("cancelled");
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
    const limits = failure === "input" ? {maxInputBytes: 10} : failure === "output" ? {maxOutputBytes: 100} : {};
    const stdout = {async write() {}}, stderr = {async write() {}};
    const run = async () => route === "file" ? runSofficeFileCli(args, {filesystem, stdout, stderr, signal: controller.signal, limits}) : createSofficeCommand({limits}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), stdout, stderr
    });
    if (failure) {
      await assert.rejects(run, error => failure === "cancel" ? error === cancelled : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(fs, "/source.odt"), sentinel);
    } else {
      assert.equal((await run()).exitCode, 0);
      check(await readFuseFile(fs, "/source.odt"), "ks-Arab-IN");
      assert.ok(chunks);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});

it("keeps independently inherited language channels when another channel changes", async () => {
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:rStyle w:val="Child"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${run("A")}${run("B", '<w:lang w:val="en-US"/>')}${run("C", '<w:lang w:bidi="hi-IN"/>')}${run("D", '<w:lang w:eastAsia="zh-CN"/>')}${run("E")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>
      <w:docDefaults><w:rPrDefault><w:rPr><w:lang w:val="fr-FR" w:eastAsia="ja-JP" w:bidi="hi-IN"/></w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="character" w:styleId="Parent"><w:rPr><w:rFonts w:ascii="Arial" w:cs="Noto Naskh Arabic"/><w:caps/><w:lang w:bidi="ks-Arab-IN"/></w:rPr></w:style>
      <w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Parent"/><w:rPr><w:lang w:val="tr-TR"/></w:rPr></w:style>
    </w:styles>`)
  });
  const files = new Map([["/source.docx", source]]), result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  assert.deepEqual(inspect(output).runs, [{text: "AB", tag: "ks-Arab-IN"}, {text: "C", tag: "hi-IN"}, {text: "DE", tag: "ks-Arab-IN"}]);
  assert.deepEqual(inspect(output, "western").runs, [{text: "A", tag: "tr-TR"}, {text: "B", tag: "en-US"}, {text: "CDE", tag: "tr-TR"}]);
  assert.deepEqual(inspect(output, "asian").runs, [{text: "ABC", tag: "ja-JP"}, {text: "D", tag: "zh-CN"}, {text: "E", tag: "ja-JP"}]);
  const properties = inspect(output).styles.flatMap(style => style.children);
  assert.ok(properties.some(node => attr(node, "font-family-complex") === "Noto Naskh Arabic"));
  assert.ok(properties.some(node => attr(node, "font-family") === "Arial"));
  assert.ok(properties.some(node => attr(node, "text-transform") === "uppercase"));
});

it("leaves an unauthored complex-script locale absent", async () => {
  const files = new Map([["/source.docx", createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr><w:lang w:val="fr-FR" w:eastAsia="zh-CN"/></w:rPr><w:t>Plain</w:t></w:r></w:p></w:body></w:document>`)
  })]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!).runs, [{text: "Plain", tag: undefined}]);
});


it("retains a complex-only run without leaking its language into the next paragraph", async () => {
  const files = new Map([["/source.docx", createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr><w:lang w:bidi="ar-SA"/></w:rPr><w:t>Arabic</w:t></w:r></w:p><w:p><w:r><w:t>Plain</w:t></w:r></w:p></w:body></w:document>`)
  })]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  assert.deepEqual(inspect(output).runs, [{text: "Arabic", tag: "ar-SA"}, {text: "Plain", tag: undefined}]);
  for (const channel of ["western", "asian"]) assert.deepEqual(inspect(output, channel).runs, [{text: "ArabicPlain", tag: undefined}]);
});
