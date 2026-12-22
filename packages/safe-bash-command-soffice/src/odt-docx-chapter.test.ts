import {PagedStorage} from "@poe-code/safe-fs/storage";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-chapter/reference.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-chapter/${name}.odt`, import.meta.url)));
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
    return readZipArchiveEntries(await readFuseFile(fs, "/output/input.docx"));
  } finally {await fs.destroy();}
}
for (const expected of reference.cases) it(`retains live chapter-name binding (${expected.base})`, async () => {
  const archive = await convert(fixture(expected.base));
  const body = [...elements(parseXml(decode(archive.get("word/document.xml"))))];
  assert.deepEqual(body.filter(n => n.localName === "p").map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), expected.paragraphs);
  assert.deepEqual(body.filter(n => n.localName === "instrText").map(n => n.text.trim()), expected.fields.map(f => f.instruction.trim()));
  assert.deepEqual(body.filter(n => n.localName === "fldChar").map(n => attr(n, "w:fldCharType")), expected.fields.flatMap(() => ["begin", "separate", "end"]));
  assert.ok(!body.some(n => n.localName === "fldSimple" || attr(n, "w:fldLock") === "true"));
  if (!expected.fields.length) return;
  for (const field of expected.fields) {
    const paragraph = body.filter(n => n.localName === "p")[field.paragraph]!;
    for (const run of paragraph.children.filter(n => n.localName === "r" && n.children.some(c => c.localName === "fldChar" || c.localName === "instrText" || c.localName === "t" && c.text === field.result))) {
      const properties = [...elements(run)];
      assert.equal(attr(properties.find(n => n.localName === "color")!, "w:val"), "3466A3");
      assert.equal(attr(properties.find(n => n.localName === "rFonts")!, "w:ascii"), expected.font);
      assert.equal(attr(properties.find(n => n.localName === "sz")!, "w:val"), "36");
    }
  }
  const styles = [...elements(parseXml(decode(archive.get("word/styles.xml"))))];
  for (const field of expected.fields) {
    const styleName = field.instruction.split('"')[1];
    const style = styles.find(n => n.localName === "style" && n.children.some(c => c.localName === "name" && attr(c, "w:val") === styleName));
    assert.ok(style);
    const heading = body.find(n => n.localName === "p" && [...elements(n)].filter(c => c.localName === "t").map(c => c.text).join("") === field.result);
    assert.ok(heading);
    assert.equal(attr([...elements(heading)].find(n => n.localName === "pStyle")!, "w:val"), attr(style, "w:styleId"));
  }
  assert.ok(decode(archive.get("word/_rels/document.xml.rels")).includes('Target="styles.xml"'));
  assert.ok(decode(archive.get("[Content_Types].xml")).includes('PartName="/word/styles.xml"'));
});

for (const mode of ["storage failure", "cancel field", "cancel publication"] as const)
it(`keeps chapter output atomic and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-docx-chapter-name-arial-level2-second"), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("> STYLEREF ")) {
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
