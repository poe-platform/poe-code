import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./docx-odt-western-tags-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), root = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")))), ...elements(root)].filter(node => node.localName === "style");
  function properties(style: XmlElement | undefined): Record<string, string> {
    if (!style) return {};
    const parent = attr(style, "parent-style-name"), own = style.children.find(node => node.localName === "text-properties");
    const result = parent ? properties(styles.find(node => attr(node, "name") === parent)) : {};
    // Each authored locale replaces the parent's locale as a whole in Writer.
    if (own && (attr(own, "language") || attr(own, "rfc-language-tag"))) {
      for (const name of ["language", "country", "script", "rfc-language-tag"]) delete result[name];
    }
    for (const attribute of own?.attributes ?? []) result[attribute.localName] = attribute.value;
    return result;
  }
  const runs: {text: string; tag: string | undefined}[] = [];
  function visit(node: XmlElement, inherited: Record<string, string> = {}) {
    const styleName = attr(node, "style-name"), own = properties(styles.find(style => attr(style, "name") === styleName));
    const active = {...inherited, ...own};
    if (own.language || own["rfc-language-tag"]) {
      for (const name of ["script", "country", "rfc-language-tag"]) if (!own[name]) delete active[name];
    }
    const tag = active["rfc-language-tag"] ?? (active.language ? [active.language, active.script, active.country === "none" ? undefined : active.country].filter(Boolean).join("-") : undefined);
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
  const lang = (value: string) => `<w:lang w:val="${value}" w:eastAsia="ja-JP" w:bidi="ar-SA"/>`;
  const inherited = placement === "inherited";
  const selected = inherited ? '<w:rStyle w:val="Child"/>' : placement === "default" || placement === "paragraph" ? "" : lang(language);
  const run = (text: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const paragraph = `<w:p>${placement === "paragraph" ? '<w:pPr><w:pStyle w:val="ParagraphChild"/></w:pPr>' : ""}${run("Before idi ", selected)}${run("istanbul", (inherited ? selected : "") + lang("en-US"))}${run(" after.", selected)}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>
      <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${lang(placement === "default" ? language : "en-US")}</w:rPr></w:rPrDefault></w:docDefaults>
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
  assert.deepEqual(runs, [{text: "Before idi ", tag}, {text: "istanbul", tag: "en-US"}, {text: " after.", tag}]);
  const metadata = parseXml(decode(parts.get("meta.xml")), {retainContent: true});
  assert.equal([...elements(metadata)].find(node => node.localName === "language")?.text, "de-DE");
  // The Japanese channel stays independent of the Western tag.
  for (const style of styles) for (const node of style.children) {
    if (attr(node, "language-asian")) assert.equal(attr(node, "language-asian"), "ja");
    if (attr(node, "language-complex")) assert.equal(attr(node, "language-complex"), "ar");
  }
}

for (const {input: language, tag} of reference.cases) for (const placement of ["direct", "inherited", "default", "paragraph"])
it(`preserves Western ${language} through ${placement} with an English reset`, async () => {
  const source = input(language, placement), original = source.slice(), files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  check(files.get("/source.odt")!, tag);
  assert.deepEqual(source, original);
});

for (const route of ["file", "command"] as const) for (const failure of [undefined, "input", "output", "cancel"] as const)
it(`preserves full Western tags and atomic ${route} output (${failure ?? "success"})`, async () => {
  const fs = createMemoryFuseFileSystem(), source = input("sr-Latn-RS", "inherited", true), sentinel = encode("previous");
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
      check(await readFuseFile(fs, "/source.odt"), "sr-Latn-RS");
      assert.ok(chunks);
    }
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
