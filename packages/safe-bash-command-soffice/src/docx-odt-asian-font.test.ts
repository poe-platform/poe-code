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
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:pPr><w:bidi w:val="0"/><w:jc w:val="left"/></w:pPr>${runs}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}>${styles}</w:styles>`)
  });
}
function run(value: string, asian: string, properties = ""): string {
  return `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:cs="DejaVu Sans"${asian ? ` w:eastAsia="${asian}"` : ""}/><w:sz w:val="24"/><w:szCs w:val="24"/>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const common = [...elements(parseXml(decode(parts.get("styles.xml"))))].filter(node => node.localName === "style");
  return nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span")).map(span => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    const properties = style.children.find(node => node.localName === "text-properties")!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size"), "12pt");
    assert.equal(attr(properties, "font-family-complex"), "DejaVu Sans");
    let asian = attr(properties, "font-family-asian");
    const parent = nodes.find(node => node.children.includes(span));
    let named = common.find(node => attr(node, "name") === (parent && attr(parent, "style-name")));
    while (asian === undefined && named) {
      const inherited = named.children.find(node => node.localName === "text-properties");
      asian = inherited && attr(inherited, "font-family-asian");
      const base = attr(named, "parent-style-name");
      named = base ? common.find(node => attr(node, "name") === base) : undefined;
    }
    return {text: text(span), asian};
  });
}

// Recorded CJK-equipped LibreOffice WASM controls select the East Asian
// family independently of Arial for Western text.
for (const family of ["Arial", "Times New Roman", "Courier New", "Noto Serif CJK SC", ""])
for (const value of ["ABC 123.", "ABC 中文 123."]) it(`preserves independent asian font ${family || "(absent)"} in ${value}`, async () => {
  const input = document(run(value, family)), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: value, asian: family || undefined}]);
  assert.deepEqual(input, original);
});

it("keeps inherited, overridden and absent asian fonts separate in adjacent runs", async () => {
  const input = document(
    run("Inherited 中文 ", "", '<w:rStyle w:val="Child"/>') +
    run("Override 中文 ", "Courier New", '<w:rStyle w:val="Child"/>') +
    run("Escaped 中文 ", "A&amp;B &quot;Asian&quot;") +
    run("Absent 中文", ""),
    '<w:style w:type="character" w:styleId="Base"><w:rPr><w:rFonts w:eastAsia="Times New Roman"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>'
  );
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [
    {text: "Inherited 中文 ", asian: "Times New Roman"},
    {text: "Override 中文 ", asian: "Courier New"},
    {text: "Escaped 中文 ", asian: 'A&B "Asian"'},
    {text: "Absent 中文", asian: undefined}
  ]);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps East Asian font export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(run("ABC 中文 123.", "", '<w:rStyle w:val="Child"/>'),
    '<w:style w:type="character" w:styleId="Base"><w:rPr><w:rFonts w:eastAsia="Noto Serif CJK SC"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>'), saved = encode("previous ODT"), scratch = new Set<unknown>();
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

it("resolves East Asian defaults, paragraph and character styles before direct overrides", async () => {
  const defaults = '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Default CJK"/></w:rPr></w:rPrDefault></w:docDefaults>';
  const paragraphStyle = '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:rPr><w:rFonts w:eastAsia="Paragraph CJK"/></w:rPr></w:style>';
  const characterStyle = '<w:style w:type="character" w:styleId="CJK"><w:rPr><w:rFonts w:eastAsia="Character CJK"/></w:rPr></w:style>';
  for (const paragraph of [false, true]) {
    const files = new Map([["/source.docx", document(
      run("Inherited 中文 ", "") + run("Character 中文 ", "", '<w:rStyle w:val="CJK"/>') + run("Direct 中文", "Direct CJK", '<w:rStyle w:val="CJK"/>'),
      defaults + (paragraph ? paragraphStyle : "") + characterStyle
    )]]);
    const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(inspect(files.get("/source.odt")!), [
      {text: "Inherited 中文 ", asian: paragraph ? "Paragraph CJK" : "Default CJK"},
      {text: "Character 中文 ", asian: "Character CJK"},
      {text: "Direct 中文", asian: "Direct CJK"}
    ]);
  }
});

// These inputs were qualified against LibreOffice WASM with explicitly loaded
// Noto Sans/Serif CJK fonts, including real Chinese glyphs rather than boxes.
for (const [name, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier New"], ["noto-serif", "Noto Serif CJK SC"]])
for (const script of ["latin", "mixed"]) it(`preserves the recorded ${name} ${script} control`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-asian-font/odt-asian-font-${name}-${script}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: script === "latin" ? "ABC DEF 123." : "ABC 中文 123.", asian: family}]);
});

it("retains an East Asian family without requiring a Western or complex font", async () => {
  const input = document('<w:r><w:rPr><w:rFonts w:eastAsia="Custom CJK"/></w:rPr><w:t>中文</w:t></w:r>');
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml")), {retainContent: true}))];
  const properties = nodes.find(node => node.localName === "text-properties" && attr(node, "font-family-asian"));
  assert.ok(properties);
  assert.equal(attr(properties, "font-family-asian"), "Custom CJK");
  assert.equal(attr(properties, "font-family"), undefined);
  assert.equal(attr(properties, "font-family-complex"), undefined);
  assert.equal(text(nodes.find(node => node.localName === "p")!), "中文");
});
