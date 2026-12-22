import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries} from "./index.js";
import reference from "./fixtures/odt-docx-toc/reference.json" with {type: "json"};

function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const text = (node: XmlElement) => [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join("");
const fixture = (base: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-docx-toc/${base}.odt`, import.meta.url)));

async function convert(input: Uint8Array) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    return parseXml(new TextDecoder().decode(readZipArchiveEntries(await readFuseFile(fs, "/input.docx")).get("word/document.xml")));
  } finally {await fs.destroy();}
}

// Recorded WASM exports supply the expected fields and cached paragraphs.
for (const expected of reference.cases) it(`preserves editable TOC semantics for ${expected.base}`, async () => {
  const document = await convert(fixture(expected.base)), nodes = [...elements(document)];
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), expected.paragraphs);
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), expected.fields.map(field => field.trim()));
  assert.deepEqual(nodes.filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), expected.fields.length ? ["begin", "separate", "end"] : []);
  const controls = nodes.filter(node => node.localName === "sdt");
  assert.equal(controls.length, expected.fields.length);
  if (!expected.fields.length) return;
  const control = controls[0]!, content = control.children.find(node => node.localName === "sdtContent")!;
  assert.equal(attr([...elements(control)].find(node => node.localName === "docPartGallery")!, "w:val"), "Table of Contents");
  assert.deepEqual(content.children.map(text), expected.paragraphs.slice(1, expected.paragraphs.indexOf("AFTER contents.")));
  assert.ok(![...elements(content.children[0]!)].some(node => node.localName === "fldChar"), "title stays outside the field result");
  assert.ok([...elements(content.children[1]!)].some(node => attr(node, "w:fldCharType") === "begin"));
  assert.ok([...elements(content.children.at(-1)!)].some(node => attr(node, "w:fldCharType") === "end"));
  assert.ok(!nodes.some(node => node.localName === "tbl"), "cached entries stay paragraphs");
});

it("retains the same paragraph properties and runs as the plain cached contents", async () => {
  function retained(node: XmlElement): unknown {
    return {name: node.name, attributes: node.attributes, text: node.text,
      children: node.children.filter(child => !(child.localName === "r" && child.children.some(part => part.localName === "fldChar" || part.localName === "instrText"))).map(retained)};
  }
  const plain = await convert(fixture("odt-toc-plain-cache")), toc = await convert(fixture("odt-toc-two-level"));
  assert.deepEqual([...elements(toc)].filter(node => node.localName === "p").map(retained), [...elements(plain)].filter(node => node.localName === "p").map(retained));
});

it("keeps separate TOCs, source switches, an empty cache, and nested fields", async () => {
  const input = createStoredZipArchive({"content.xml": new TextEncoder().encode(`
    <office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0">
      <office:body><office:text>
        <text:table-of-content><text:table-of-content-source text:use-outline-level="false"/>
          <text:index-body><text:p>Cached <text:title>Book title</text:title></text:p></text:index-body>
        </text:table-of-content><text:p>Between</text:p>
        <text:table-of-content><text:table-of-content-source text:outline-level="1" text:use-index-marks="false"/>
          <text:index-body><text:index-title><text:p>Empty contents</text:p></text:index-title></text:index-body>
        </text:table-of-content><text:p>After</text:p>
      </office:text></office:body>
    </office:document-content>`),
    "meta.xml": new TextEncoder().encode('<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/"><office:meta><dc:title>Book title</dc:title></office:meta></office:document-meta>')});
  const document = await convert(input), nodes = [...elements(document)];
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()), ["TOC \\f", "TITLE", 'TOC \\o "1-1"']);
  const controls = nodes.filter(node => node.localName === "sdt");
  assert.equal(controls.length, 2);
  assert.deepEqual([...elements(controls[0]!)].filter(node => node.localName === "fldChar").map(node => attr(node, "w:fldCharType")), ["begin", "separate", "begin", "separate", "end", "end"]);
  assert.deepEqual(nodes.filter(node => node.localName === "p").map(text), ["Cached Book title", "Between", "Empty contents", "", "After"]);
  assert.ok(!nodes.some(node => attr(node, "w:dirty") || node.localName === "updateFields"), "conversion does not request cache recomputation");
});

for (const mode of ["storage failure", "cancel"] as const) it(`preserves input and destination on TOC ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("odt-toc-stale-cache"), saved = new TextEncoder().encode("previous DOCX");
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    if (new TextDecoder().decode(bytes).includes(" TOC")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", saved);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "docx", "/input.odt"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
  } finally {await fs.destroy();}
});
