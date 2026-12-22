import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-sequence/reference.json" with {type: "json"};
import references from "./fixtures/odt-docx-sequence-reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-sequence/${name}.odt`, import.meta.url)));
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
// Recorded LibreOffice WASM exports and rereads; tests do not load the oracle.
for (const expected of reference.cases) it(`preserves editable caption counters (${expected.id})`, async () => {
  const body = await convert(fixture(expected.id));
  const paragraphs = body.filter(node => node.localName === "p");
  assert.deepEqual(paragraphs.map(node => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  const fields = [...expected.fields, ...references.cases.find(value => value.id === expected.id)!.fields];
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text), fields.map(field => field.instruction));
  assert.deepEqual(body.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), fields.flatMap(() => ["begin", "separate", "end"]));
  assert.ok(!body.some(node => node.localName === "fldSimple" || attr(node, "w:fldLock") === "true"));
  for (const field of expected.fields) {
    const paragraph = paragraphs[field.paragraph]!;
    const nodes = [...elements(paragraph)];
    const begin = nodes.findIndex(node => attr(node, "w:fldCharType") === "begin");
    const separate = nodes.findIndex(node => attr(node, "w:fldCharType") === "separate");
    const end = nodes.findIndex(node => attr(node, "w:fldCharType") === "end");
    assert.equal(nodes.slice(0, begin).filter(node => node.localName === "t").map(node => node.text).join("").length, field.start);
    assert.equal(nodes.slice(separate, end).filter(node => node.localName === "t").map(node => node.text).join(""), field.result);
    // Field markers need the same formatting as the initial cached value.
    for (const run of paragraph.children.filter(node => node.localName === "r" && node.children.some(child => child.localName === "fldChar" || child.localName === "instrText" || child.localName === "t" && child.text === field.result))) {
      const properties = [...elements(run)];
      assert.equal(attr(properties.find(node => node.localName === "rFonts")!, "w:ascii"), expected.font);
      assert.equal(attr(properties.find(node => node.localName === "sz")!, "w:val"), "36");
      assert.equal(attr(properties.find(node => node.localName === "color")!, "w:val"), "3466A3");
    }
  }
});

it("retains unstyled, empty and adjacent sequence fields with escaped names and split caches", async () => {
  const input = createStoredZipArchive({"mimetype": encode("application/vnd.oasis.opendocument.text"), "content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0"><office:body><office:text><text:p>Before <text:sequence text:name="Fig&amp;Table" style:num-format="I"/><text:sequence text:name="Figure">9<text:span>9</text:span></text:sequence> after</text:p></office:text></office:body></office:document-content>')});
  const body = await convert(input);
  assert.deepEqual(body.filter(node => node.localName === "instrText").map(node => node.text), [" SEQ Fig&Table \\* ROMAN ", " SEQ Figure \\* ARABIC "]);
  assert.deepEqual(body.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), ["begin", "separate", "end", "begin", "separate", "end"]);
  assert.equal(body.filter(node => node.localName === "t").map(node => node.text).join(""), "Before 99 after");
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps caption output atomic and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-sequence-arabic-arial-double"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("> SEQ ")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel field") controller.abort(failure);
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
