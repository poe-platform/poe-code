import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (id: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-placeholder/${id}.odt`, import.meta.url)));
interface Placeholder {properties: {name: string; attributes: Record<string, string>}[]; content: string}
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-placeholder/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; font: string; sha256: string; paragraphs: string[]; controls: Placeholder[]}[];
};
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.docx"]);
    return [...elements(parseXml(decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml"))))];
  } finally {await fs.destroy();}
}
function controls(paragraph: XmlElement): Placeholder[] {
  return paragraph.children.filter(node => node.localName === "sdt").map(control => {
    const properties = control.children.find(node => node.localName === "sdtPr")!;
    assert.deepEqual(control.children.map(node => node.localName), ["sdtPr", "sdtContent"]);
    return {properties: properties.children.map(node => ({name: node.localName,
      attributes: Object.fromEntries(node.attributes.map(attribute => [attribute.localName, attribute.value]))})),
    content: [...elements(control)].filter(node => node.localName === "t").map(node => node.text).join("")};
  });
}
// Compact expectations recorded from LibreOffice WASM DOCX exports, never run in CI.
for (const expected of reference.cases) it(`preserves editable placeholder (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const body = await convert(input), paragraphs = body.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  assert.deepEqual(controls(paragraphs[1]!), expected.controls);
  for (const run of [...elements(paragraphs[1]!)].filter(node => node.localName === "r")) {
    const nodes = [...elements(run)];
    assert.equal(attr(nodes.find(node => node.localName === "rFonts")!, "ascii"), expected.font);
    assert.equal(attr(nodes.find(node => node.localName === "sz")!, "val"), "36");
    assert.equal(attr(nodes.find(node => node.localName === "color")!, "val"), "3466A3");
  }
});
it("streams escaped names and prompts and preserves adjacent unstyled placeholders", async t => {
  const label = "a".repeat(4094) + '🚀 R&D <draft> "quoted" '.repeat(500), alias = 'A&B "prompt"';
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Before <text:placeholder text:placeholder-type="text" text:description="${escape(alias)}">&lt;${escape(label)}&gt;</text:placeholder><text:placeholder text:placeholder-type="text"/><text:placeholder text:placeholder-type="text" text:description=""></text:placeholder> After</text:p></office:text></office:body></office:document-content>`)});
  const body = await convert(input), paragraph = body.find(node => node.localName === "p")!;
  const properties = ["temporary", "showingPlcHdr", "text"].map(name => ({name, attributes: {}}));
  assert.deepEqual(controls(paragraph), [
    {properties: [{name: "alias", attributes: {val: alias}}, ...properties], content: label},
    {properties, content: ""}, {properties, content: ""}
  ]);
  assert.equal([...elements(paragraph)].filter(n => n.localName === "t").map(n => n.text).join(""), `Before ${label} After`);
});

for (const mode of ["storage failure", "cancel placeholder", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("arial-text"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes("<w:sdt>")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel placeholder") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "cancel publication") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
