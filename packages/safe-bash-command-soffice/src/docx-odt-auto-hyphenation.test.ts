import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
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
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-auto-hyphenation/${name}.docx`, import.meta.url)));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-auto-hyphenation/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; sha256: string; paragraphs: {text: string; hyphenate: boolean}[]}[];
};
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = ["styles.xml", "content.xml"].flatMap(name => [...elements(parseXml(decode(parts.get(name)), {retainContent: true}))]);
  const styles = nodes.filter(node => node.localName === "style" && attr(node, "family") === "paragraph");
  const fallback = nodes.find(node => node.localName === "default-style" && attr(node, "family") === "paragraph");
  const property = (style: XmlElement | undefined): string | undefined => {
    const properties = style?.children.find(node => node.localName === "text-properties");
    return properties && attr(properties, "hyphenate");
  };
  return nodes.filter(node => node.localName === "p").map(paragraph => {
    let style = styles.find(node => attr(node, "name") === attr(paragraph, "style-name")), value: string | undefined;
    for (let count = 0; style && value === undefined; count++) {
      assert.ok(count < styles.length, "paragraph style inheritance must terminate");
      value = property(style);
      const parent = attr(style, "parent-style-name");
      style = parent ? styles.find(node => attr(node, "name") === parent) : undefined;
    }
    return {text: text(paragraph), hyphenate: (value ?? property(fallback) ?? "false") === "true"};
  });
}

// Actual Matbee 2.7.2 WASM exports. These flags describe editable metadata;
// the reference does not demonstrate automatic hyphen insertion or PDF layout changes.
for (const row of recorded.cases) it(`preserves recorded automatic-hyphenation eligibility: ${row.name}`, async () => {
  const source = input(row.name), saved = source.slice(), files = new Map([["/source.docx", source]]);
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  assert.deepEqual(inspect(files.get("/source.odt")!), row.paragraphs);
});

for (const enabled of [false, true]) it(`resolves document, paragraph defaults and named styles with default ${enabled}`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const suppress = (value: boolean) => `<w:suppressAutoHyphens w:val="${value ? "on" : "off"}"/>`;
  const paragraphs = ["", '<w:pStyle w:val="Child"/>', `<w:pStyle w:val="Child"/>${suppress(!enabled)}`, suppress(enabled), "", '<w:pStyle w:val="Isolated"/>'];
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${paragraphs.map((properties, index) => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`).join("")}</w:body></w:document>`),
    "word/settings.xml": encode(`<w:settings ${ns}><w:autoHyphenation w:val="${enabled}"/></w:settings>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:pPrDefault><w:pPr>${suppress(!enabled)}</w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:pPr>${suppress(enabled)}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Parent"><w:pPr>${suppress(enabled)}</w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style><w:style w:type="paragraph" w:styleId="Isolated"><w:name w:val="Isolated"/></w:style></w:styles>`)
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [!enabled, !enabled, enabled, !enabled, !enabled, enabled].map((hyphenate, index) => ({text: `Paragraph ${index}`, hyphenate})));
});

for (const setting of [undefined, "", ' w:val="on"', ' w:val="off"']) it(`reads settings without a styles part: ${setting ?? "absent"}`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:t>automatic hyphenation</w:t></w:r></w:p></w:body></w:document>`),
    ...(setting === undefined ? {} : {"word/settings.xml": encode(`<w:settings ${ns}><w:autoHyphenation${setting}/></w:settings>`)})
  });
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{text: "automatic hyphenation", hyphenate: setting === "" || setting === ' w:val="on"'}]);
});

for (const mode of ["command", "storage", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps hyphenation export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = input("mixed"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:hyphenate="true"')) {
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
    await writeFuseFile(backing, "/source.docx", source); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), recorded.cases.find(row => row.name === "mixed")!.paragraphs);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.ok(reached);
    assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), source);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
