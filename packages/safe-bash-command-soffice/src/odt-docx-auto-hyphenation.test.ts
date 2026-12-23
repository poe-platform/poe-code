import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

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
const input = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-auto-hyphenation/${name}.odt`, import.meta.url)));
const recorded = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-auto-hyphenation/wasm.json", import.meta.url), "utf8")) as {
  cases: {name: string; sha256: string; paragraphs: {text: string; hyphenate: boolean}[]}[];
};
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const document = parseXml(decode(parts.get("word/document.xml")), {retainContent: true});
  return [...elements(document)].filter(node => node.localName === "p").map(paragraph => {
    const properties = paragraph.children.find(node => node.localName === "pPr");
    const suppress = properties?.children.find(node => node.localName === "suppressAutoHyphens");
    return {text: text(paragraph), hyphenate: suppress !== undefined && ["0", "false", "off"].includes(attr(suppress, "val") ?? "true")};
  });
}

// Actual Matbee 2.7.2 WASM exports. These flags describe editable metadata;
// the reference does not demonstrate automatic hyphen insertion or PDF layout changes.
for (const run of [runSofficeCli, runSofficeCliSync]) for (const row of recorded.cases)
it(`preserves recorded automatic-hyphenation eligibility: ${row.name} (${run.name})`, async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Hyphenation export must not fetch");});
  const source = input(row.name), saved = source.slice(), files = new Map([["/source.odt", source]]);
  assert.equal(createHash("sha256").update(source).digest("hex"), row.sha256);
  const result = await run(["--headless", "--convert-to", "docx", "--outdir", "/output", "/source.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(source, saved);
  assert.deepEqual(inspect(files.get("/output/source.docx")!), row.paragraphs);
  assert.equal(files.size, 2);
  assert.equal(fetch.mock.callCount(), 0);
});

for (const run of [runSofficeCli, runSofficeCliSync]) for (const enabled of [false, true])
it(`resolves default, named and automatic ODT styles with default ${enabled} (${run.name})`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
  const style = (name: string, parent: string, flag?: boolean) => `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}>${flag === undefined ? "" : `<style:text-properties fo:hyphenate="${flag ? "1" : "0"}"/>`}</style:style>`;
  const paragraphs = ["", "Child", "Override", "Automatic", "Child", "", "Unrelated"];
  const source = createStoredZipArchive({
    "mimetype": encode("application/vnd.oasis.opendocument.text"),
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:hyphenate="${enabled}"/></style:default-style>${style("Parent", "", !enabled)}${style("Child", "Parent")}${style("Unrelated", "")}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("Override", "Child", enabled)}${style("Automatic", "Child")}</office:automatic-styles><office:body><office:text>${paragraphs.map((name, index) => `<text:p${name ? ` text:style-name="${name}"` : ""}>Paragraph ${index}</text:p>`).join("")}</office:text></office:body></office:document-content>`)
  });
  const files = new Map([["/source.odt", source]]);
  const result = await run(["--convert-to", "docx", "/source.odt"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.docx")!), [enabled, !enabled, enabled, !enabled, !enabled, enabled, enabled].map((hyphenate, index) => ({text: `Paragraph ${index}`, hyphenate})));
});

for (const [enabled, disabled] of [["en-US-on", "en-US-off"], ["de-DE-on", "de-DE-off"], ["style-enable", "style-disable"], ["override-enable", "override-disable"]])
it(`changes only hyphenation metadata for ${enabled} and ${disabled}`, () => {
  const outputs = [enabled!, disabled!].map(name => {
    const files = new Map([["/source.odt", input(name)]]);
    const result = runSofficeCliSync(["--convert-to", "docx", "/source.odt"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const entries = readZipArchiveEntries(files.get("/source.docx")!);
    const document = decode(entries.get("word/document.xml"));
    const property = `<w:suppressAutoHyphens w:val="${name === enabled ? 0 : 1}"/>`;
    assert.equal(document.split(property).length - 1, 2);
    entries.set("word/document.xml", encode(document.split(property).join("")));
    return entries;
  });
  assert.deepEqual(outputs[0], outputs[1], "all ZIP members and ordinary formatting stay unchanged");
});

for (const mode of ["command", "storage", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps hyphenation export bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = input("mixed"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('w:suppressAutoHyphens w:val="0"')) {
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
    await writeFuseFile(backing, "/source.odt", source); await writeFuseFile(backing, "/source.docx", saved);
    const args = ["--headless", "--convert-to", "docx:Office Open XML Text", "/source.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.docx")), recorded.cases.find(row => row.name === "mixed")!.paragraphs);
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "output limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.docx"), saved);
    }
    assert.ok(reached);
    assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.odt"), source);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
