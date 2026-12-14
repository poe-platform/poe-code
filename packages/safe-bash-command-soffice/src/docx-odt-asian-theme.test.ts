import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function document(runs: string, styles = ""): Uint8Array {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  return createStoredZipArchive({
    "word/_rels/document.xml.rels": encode('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="theme" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr><w:bidi w:val="0"/><w:jc w:val="left"/></w:pPr>${runs}</w:p></w:body></w:document>`),
    "word/theme/theme1.xml": encode(`<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:fontScheme><a:majorFont><a:latin typeface="Arial"/><a:ea typeface="Noto Sans CJK SC"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface="Noto Serif CJK SC"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
function run(value: string, asian: string, properties = ""): string {
  return `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"${asian ? ` w:eastAsia="${asian}"` : ""}/><w:sz w:val="24"/><w:szCs w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size"), "12pt");
    assert.equal(attr(properties, "font-family-complex"), "DejaVu Sans");
    return {text: text(span), asian: attr(properties, "font-family-asian")};
  });
}

// Recorded controls from the CJK-equipped LibreOffice WASM converter.
for (const [name, family] of [
  ["direct-minor", "Noto Serif CJK SC"], ["direct-major", "Noto Sans CJK SC"],
  ["explicit-serif", "Noto Serif CJK SC"], ["minor-over-explicit", "Noto Serif CJK SC"],
  ["major-over-explicit", "Noto Sans CJK SC"], ["default-minor", "Noto Serif CJK SC"],
  ["style-minor", "Noto Serif CJK SC"], ["latin-minor", "Noto Serif CJK SC"]
]) it(`resolves recorded East Asian theme control ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-asian-theme/eastasia-theme-${name}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: name === "latin-minor" ? "ABC DEF 123." : "ABC 中文 123.", asian: family}]);
});

// Recorded supplemental selections from the same CJK-equipped WASM converter.
for (const [name, family] of [
  ["zhCN", "Noto Serif CJK SC"], ["zhTW", "Noto Sans CJK SC"],
  ["jaJP", "Noto Serif CJK SC"], ["no-language", "Noto Sans CJK SC"],
  ["missing-script", "Noto Sans CJK SC"], ["empty-ea", "Noto Serif CJK SC"],
  ["major-zhCN", "Noto Sans CJK SC"], ["run-language-only", "Noto Sans CJK SC"]
]) it(`resolves recorded supplemental East Asian theme control ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-asian-theme/eastasia-supplemental-${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: "ABC 中文 123.", asian: family}]);
  assert.deepEqual(input, original);
});

for (const [language, script, family, expected] of [
  ["zh-SG", "Hans", "Noto Serif CJK SC", "Noto Serif CJK SC"],
  ["zh-Hans", "Hans", "Noto Serif CJK SC", "Noto Serif CJK SC"],
  ["ZH-hk", "Hant", "Noto Serif CJK SC", "Noto Serif CJK SC"],
  ["zh-MO", "Hant", "Noto Serif CJK SC", "Noto Serif CJK SC"],
  ["zh-Hant", "Hant", "Noto Serif CJK SC", "Noto Serif CJK SC"],
  ["ko-KR", "Hang", "Noto Serif CJK SC", "Noto Serif CJK SC"],
  ["unknown", "Hans", "Noto Serif CJK SC", "Noto Sans CJK SC"],
  ["zh-CN", "Hans", "", "Noto Sans CJK SC"]
]) it(`selects supplemental script ${script} for ${language} with family '${family}'`, async () => {
  const parts = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-asian-theme/eastasia-supplemental-zhCN.docx", import.meta.url))));
  parts.set("word/settings.xml", encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:themeFontLang w:eastAsia="${language}"/></w:settings>`));
  parts.set("word/theme/theme1.xml", encode(decode(parts.get("word/theme/theme1.xml")).replace('<a:font script="Hans" typeface="Noto Serif CJK SC"/>', `<a:font script="${script}" typeface="${family}"/>`)));
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: "ABC 中文 123.", asian: expected}]);
});

it("retains theme inheritance and direct explicit overrides independently of other slots", async () => {
  const input = document(
    run("Inherited 中文 ", "", '<w:rStyle w:val="Child"/>') +
    run("Override 中文 ", "Courier New", '<w:rStyle w:val="Child"/>') +
    run("Default 中文", ""),
    '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsiaTheme="majorEastAsia"/></w:rPr></w:rPrDefault></w:docDefaults>' +
    '<w:style w:type="character" w:styleId="Base"><w:rPr><w:rFonts w:eastAsiaTheme="minorEastAsia"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>'
  );
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [
    {text: "Inherited 中文 ", asian: "Noto Serif CJK SC"},
    {text: "Override 中文 ", asian: "Courier New"},
    {text: "Default 中文", asian: "Noto Sans CJK SC"}
  ]);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps East Asian font export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-asian-theme/eastasia-supplemental-zhCN.docx", import.meta.url))), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:font-family-asian="Noto Serif CJK SC"')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), [{text: "ABC 中文 123.", asian: "Noto Serif CJK SC"}]);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") {assert.ok(reached); assert.ok(opened > 0);}
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

