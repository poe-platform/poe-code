import assert from "node:assert/strict";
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
function document(kind: "footnote" | "endnote", properties: string[]): Uint8Array {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Right"><w:pPr><w:ind w:right="1440"/></w:pPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`),
    [`word/${kind}s.xml`]: encode(`<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1">${properties.map(property => `<w:p><w:pPr>${property}</w:pPr><w:r><w:t>Note paragraph</w:t></w:r></w:p>`).join("")}</w:${kind}></w:${kind}s>`)
  });
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  return nodes.filter(node => node.localName === "note-body").flatMap(note => note.children.filter(node => node.localName === "p")).map(paragraph => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    return {right: attr(properties, "margin-right"), left: attr(properties, "margin-left"), first: attr(properties, "text-indent")};
  });
}

for (const kind of ["footnote", "endnote"] as const) it(`retains signed and inherited ${kind} right margins without changing neighboring indents`, async () => {
  const cases = [
    ["", 0, 0, 0], ['<w:ind w:right="0"/>', 0, 0, 0],
    ['<w:ind w:right="720"/>', 36, 0, 0], ['<w:ind w:right="1440"/>', 72, 0, 0],
    ['<w:ind w:right="7400"/>', 370, 0, 0], ['<w:ind w:right="-720"/>', -36, 0, 0],
    ['<w:pStyle w:val="Right"/>', 72, 0, 0],
    ['<w:ind w:right="1440" w:left="400" w:firstLine="200"/>', 72, 20, 10],
    ['<w:ind w:right="1440" w:left="400" w:hanging="200"/>', 72, 20, -10]
  ] as const;
  const input = document(kind, cases.flatMap(([property]) => [property, ""])), original = input.slice();
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual(inspect(files.get("/source.odt")!), cases.flatMap(([, right, left, first]) => [
    {right: `${right}pt`, left: `${left}pt`, first: `${first}pt`}, {right: "0pt", left: "0pt", first: "0pt"}
  ]));
});
for (const kind of ["footnote", "endnote"] as const) for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps right-indent ODT IO bounded and publication atomic (${mode}, ${kind})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(kind, ['<w:ind w:right="800"/>']), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:margin-right="40pt"')) {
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
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, signal: controller.signal, ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.equal(inspect(await readFuseFile(backing, "/source.odt"))[0]?.right, "40pt");
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode === "cancel" || mode === "cancel storage" ? error === failure : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});

// Margins from actual LibreOffice WASM 2.7.2 DOCX -> ODT conversions.
for (const kind of ["footnote", "endnote"] as const) for (const [name, right] of [
  ["absent", 0], ["zero", 0], ["positive", 36], ["wide", 72],
  ["narrow", 370], ["negative", -36], ["inherited", 72]
] as const) it(`matches recorded WASM ${kind} right margin (${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-note-right-indent/right-indent-${kind}-${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual(inspect(files.get("/source.odt")!).map(p => p.right), [`${right}pt`, "0pt", "0pt"]);
});
