import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {parseDocxStories} from "./docx-stories.js";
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
function document(kind: "header" | "footer", properties: string[], text = "Story paragraph"): Uint8Array {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="First"><w:pPr><w:ind w:firstLine="720"/></w:pPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${w}">${properties.map(property => `<w:p><w:pPr>${property}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`).join("")}</w:${kind === "header" ? "hdr" : "ftr"}>`)
  });
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  return nodes.filter(node => node.localName === "header" || node.localName === "footer").flatMap(note => note.children.filter(node => node.localName === "p")).map(paragraph => {
    const style = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(paragraph, "style-name"))!;
    const properties = style.children.find(node => node.localName === "paragraph-properties")!;
    return {left: attr(properties, "margin-left"), right: attr(properties, "margin-right"), first: attr(properties, "text-indent")};
  });
}

for (const kind of ["header", "footer"] as const) it(`retains signed and inherited ${kind} first-line indents without changing neighboring indents`, async () => {
  const cases = [
    ["", 0], ['<w:ind w:firstLine="0"/>', 0],
    ['<w:ind w:firstLine="720"/>', 36], ['<w:ind w:firstLine="1440"/>', 72],
    ['<w:ind w:hanging="720"/>', -36], ['<w:ind w:hanging="1440"/>', -72],
    ['<w:pStyle w:val="First"/>', 36],
    ['<w:pStyle w:val="First"/><w:ind w:firstLine="0"/>', 0],
    ['<w:pStyle w:val="First"/><w:ind w:hanging="360"/>', -18],
    ['<w:ind w:left="400" w:right="400" w:firstLine="200"/>', 10],
    ['<w:ind w:left="400" w:right="400" w:firstLine="200" w:hanging="360"/>', -18]
  ] as const;
  const input = document(kind, cases.flatMap(([property]) => [property, ""])), original = input.slice();
  const entries = readZipArchiveEntries(input);
  const parsed = parseDocxStories(parseXml(decode(entries.get("word/document.xml"))), entries, 612, 792);
  assert.deepEqual(parsed?.[0]?.[kind].filter(part => "alignment" in part).map(part => "alignment" in part ? part.firstLineIndent : undefined), cases.flatMap(([, first]) => [first, 0]));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual(inspect(files.get("/source.odt")!), cases.flatMap(([property, first]) => [
    {left: property.includes('w:left="400"') ? "20pt" : "0pt", right: property.includes('w:right="400"') ? "20pt" : "0pt", first: `${first}pt`}, {left: "0pt", right: "0pt", first: "0pt"}
  ]));
});
for (const kind of ["header", "footer"] as const) for (const mode of ["file", "command", "input limit", "output limit", "cancel", "storage", "cancel storage"] as const) it(`keeps first-indent ODT IO bounded and publication atomic (${mode}, ${kind})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document(kind, ['<w:ind w:firstLine="800"/>']), saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('fo:text-indent="40pt"')) {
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
      assert.equal(inspect(await readFuseFile(backing, "/source.odt"))[0]?.first, "40pt");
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

// Recorded LibreOffice WASM converter 2.7.2 values; original paired DOCX controls.
for (const kind of ["header", "footer"] as const) for (const [name, first] of [
  ["absent", 0], ["zero", 0], ["first36", 36], ["first72", 72],
  ["hanging36", -36], ["hanging72", -72], ["inherited", 36]
] as const) it(`matches recorded WASM ${kind} first-line indent (${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-first-indent/first-indent-${kind}-${name}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual(inspect(files.get("/source.odt")!).map(p => p.first), [`${first}pt`]);
});

for (const kind of ["header", "footer"] as const) for (const hanging of [false, true]) it(`retains ${kind} wrapping text with separate first-line and paragraph margins (${hanging ? "hanging" : "first line"})`, async () => {
  const input = document(kind, [`<w:ind w:left="720" w:${hanging ? "hanging" : "firstLine"}="720"/>`], "Word ".repeat(40).trim());
  const files = new Map([["/source.docx", input]]);
  const odt = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(odt.exitCode, 0, odt.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), [{left: "36pt", right: "0pt", first: `${hanging ? -36 : 36}pt`}]);
  const content = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/source.odt")!).get("styles.xml")), {retainContent: true}))];
  const story = content.find(node => node.localName === kind)!;
  assert.equal(story.children.filter(node => node.localName === "p").length, 1);
  assert.equal([...elements(story)].filter(node => node.localName === "span").map(node => node.text).join(""), "Word".repeat(40));
  assert.equal([...elements(story)].filter(node => node.localName === "s").reduce((count, node) => count + Number(attr(node, "c") ?? 1), 0), 39);
});
