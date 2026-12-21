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
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-statistic-metadata/${name}.odt`, import.meta.url)));
const reference = JSON.parse(readFileSync(new URL("./fixtures/odt-docx-paragraph-count/reference.json", import.meta.url), "utf8")) as {
  cases: {id: string; sha256: string; font: string; paragraphs: string[]}[];
};
async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 16384); return fs.write!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "output"]);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.docx"]);
    const body = [...elements(parseXml(decode(readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx")).get("word/document.xml"))))];
    assert.ok(!body.some(node => ["fldSimple", "fldChar", "instrText"].includes(node.localName)));
    return body.filter(node => node.localName === "p");
  } finally {await fs.destroy();}
}
const text = (node: XmlElement) => [...elements(node)].filter(n => n.localName === "t").map(n => n.text).join("");
// Recorded WASM exports a literal 1 without stored statistics, or 999 with them.
// Saved-DOCX rereads retain that literal; the original ODT PDF's 3 is separate.
for (const expected of reference.cases) it(`expands paragraph statistics (${expected.id})`, async () => {
  const input = fixture(expected.id);
  assert.equal(createHash("sha256").update(input).digest("hex"), expected.sha256);
  const paragraphs = await convert(input);
  assert.deepEqual(paragraphs.map(text), expected.paragraphs);
  if (expected.id.includes("linked")) {
    const value = expected.id.endsWith("metadata") ? "999" : "1";
    const run = paragraphs[1]!.children.find(node => node.localName === "r" && text(node) === value);
    assert.ok(run);
    const nodes = [...elements(run)];
    assert.equal(attr(nodes.find(node => node.localName === "rFonts")!, "w:ascii"), expected.font);
    assert.equal(attr(nodes.find(node => node.localName === "sz")!, "w:val"), "36");
    assert.equal(attr(nodes.find(node => node.localName === "color")!, "w:val"), "3466A3");
  }
});
it("expands an empty paragraph-count without metadata or styles", async () => {
  const input = createStoredZipArchive({"content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Value: <text:paragraph-count/> end.</text:p></office:text></office:body></office:document-content>')});
  assert.deepEqual((await convert(input)).map(text), ["Value: 1 end."]);
});
it("resolves metadata namespaces and ignores stale caches and invalid counts", async () => {
  const entries = readZipArchiveEntries(fixture("odt-docx-statistic-paragraph-arial-linked"));
  for (const [value, expected] of [["0", "0"], ["42", "42"], ["", "1"], ["-1", "1"], ["1.5", "1"], ["2147483648", "1"], ["9".repeat(16384), "1"]]) {
    entries.set("meta.xml", encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:m="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:wrong="urn:wrong"><office:meta><wrong:document-statistic m:paragraph-count="88"/><m:document-statistic wrong:paragraph-count="77" paragraph-count="66" m:paragraph-count="${value}"/></office:meta></office:document-meta>`));
    assert.deepEqual((await convert(createStoredZipArchive(Object.fromEntries(entries)))).map(text), ["DocStart", `Value: ${expected} end.`, "DocEnd"]);
  }
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps source and destination intact on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-statistic-paragraph-arial-linked"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (decode(bytes).includes('<w:t xml:space="preserve">1</w:t>')) {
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
