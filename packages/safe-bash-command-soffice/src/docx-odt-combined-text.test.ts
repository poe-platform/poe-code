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
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-combined-text/${name}.docx`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), header = new DataView(output.buffer, output.byteOffset);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  assert.equal(header.getUint16(8, true), 0);
  assert.equal(header.getUint16(28, true), 0);
  assert.equal(decode(output.subarray(30, 38)), "mimetype");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  for (const node of manifest.filter(node => node.localName === "file-entry")) {
    const path = attr(node, "full-path")!;
    if (path !== "/") assert.ok(parts.has(path), path);
  }
  for (const node of [...content, ...styles]) {
    const name = attr(node, "style-name");
    if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
  }
  assert.equal(content.filter(node => node.localName === "p").length, 1);
  assert.equal(content.filter(node => node.localName === "line-break").length, 0);
  const combineNames = ["text-combine", "text-combine-start-char", "text-combine-end-char"];
  const definitions = [...content, ...styles].filter(node => node.localName === "style");
  function item(style: XmlElement | undefined): XmlElement | undefined {
    if (!style) return undefined;
    const properties = style.children.find(node => node.localName === "text-properties");
    if (properties && combineNames.some(name => attr(properties, name) !== undefined)) return properties;
    return item(definitions.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  function* runs(node: XmlElement, inherited?: XmlElement): Generator<{text: string; combine: string | undefined; properties: XmlElement}> {
    const style = definitions.find(style => attr(style, "name") === attr(node, "style-name"));
    const combined = item(style) ?? inherited;
    if (node.localName === "span" && !node.children.some(child => child.localName === "span")) {
      const properties = style!.children.find(node => node.localName === "text-properties")!;
      yield {text: text(node), combine: combined && attr(combined, "text-combine"), properties: {...properties,
        attributes: [...properties.attributes.filter(attribute => !combineNames.includes(attribute.localName)),
          ...(combined?.attributes.filter(attribute => combineNames.includes(attribute.localName)) ?? [])]
      }};
    } else for (const child of node.children) yield* runs(child, combined);
  }
  return [...runs(content.find(node => node.localName === "body")!)];
}

function bracketed(combine: number, brackets: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr><w:t xml:space="preserve">Before </w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:eastAsianLayout w:combine="${combine}" w:combineBrackets="${brackets}"/></w:rPr><w:t>AB CD</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr><w:t xml:space="preserve"> After</w:t></w:r></w:p></w:body></w:document>`)});
}

// Recorded LibreOffice WASM 2.7.2 prefix/suffix semantics; disabled combine stays disabled.
for (const combine of [0, 1]) for (const [brackets, pair] of [["none", ""], ["round", "()"], ["square", "[]"], ["angle", "<>"], ["curly", "{}"]])
it(`preserves separate ${brackets} brackets with combine=${combine} in ODT`, async () => {
  const input = bracketed(combine, brackets!), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.equal(runs.map(run => run.text).join(""), "Before AB CD After");
  assert.deepEqual(runs.map(run => run.text), ["Before ", "AB CD", " After"]);
  assert.equal(runs[1]!.combine, combine ? "lines" : "none");
  assert.equal(attr(runs[1]!.properties, "text-combine-start-char") ?? "", pair![0] ?? "");
  assert.equal(attr(runs[1]!.properties, "text-combine-end-char") ?? "", pair![1] ?? "");
  for (const run of runs.filter(run => run.text !== "AB CD")) {
    assert.equal(run.combine, undefined);
    assert.equal(attr(run.properties, "text-combine-start-char") ?? "", "");
    assert.equal(attr(run.properties, "text-combine-end-char") ?? "", "");
  }
});

// Recorded LibreOffice WASM 2.7.2 properties for combine=1 and explicit combine=0.
for (const [kind, combine] of [["combine-0", "none"], ["combine-1", "lines"]] as const)
it(`preserves ${kind} combined character layout in ODT`, async () => {
  const input = fixture(kind), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(({text, combine}) => ({text, combine})), [
    {text: "Before ", combine: undefined}, {text: "AB CD", combine}, {text: " After", combine: undefined}
  ]);
  for (const run of runs) {
    assert.equal(attr(run.properties, "font-family"), "Arial");
    assert.equal(attr(run.properties, "font-size"), "12pt");
  }
});

it("keeps inherited combine, explicit resets and surrounding Unicode in streamed table cells", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Before ", "", undefined],
    [" café  🙂 ".repeat(2000), '<w:rStyle w:val="Child"/>', "lines"],
    ["Between", "", undefined],
    ["Omitted", '<w:rStyle w:val="Child"/><w:eastAsianLayout/>', "lines"],
    ["Reset", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:combine="0"/>', "none"],
    ["No brackets", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:combine="1" w:combineBrackets="none"/>', "lines"],
    ["Combined", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:combine="1" w:combineBrackets="square"/>', "lines"],
    [" After", "", undefined]
  ] as const;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tr><w:tc><w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:b/><w:i/><w:color w:val="123456"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Combined"><w:rPr><w:eastAsianLayout w:combine="1" w:combineBrackets="round"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Combined"/></w:style></w:styles>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(run => run.text), cases.map(([text]) => text));
  assert.deepEqual(runs.map(run => run.combine), cases.map(([, , combine]) => combine));
  assert.deepEqual(runs.map(run => attr(run.properties, "text-combine-start-char") ?? ""), ["", "(", "", "(", "", "", "[", ""]);
  assert.deepEqual(runs.map(run => attr(run.properties, "text-combine-end-char") ?? ""), ["", ")", "", ")", "", "", "]", ""]);
  for (const {properties} of runs) {
    for (const [name, value] of [["font-weight", "bold"], ["font-style", "italic"], ["color", "#123456"], ["font-family", "Arial"], ["font-size", "12pt"]]) assert.equal(attr(properties, name!), value);
  }
});

it("preserves document combine defaults and inherited character resets", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [["Inherited", "", "lines"], ["Reset", '<w:rStyle w:val="Child"/>', "none"], ["Resumed", "", "lines"]] as const;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${cases.map(([text, properties]) => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:eastAsianLayout w:combine="1"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Flat"><w:rPr><w:eastAsianLayout w:combine="0"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Flat"/></w:style></w:styles>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!).map(({text, combine}) => [text, combine]), cases.map(([text, , combine]) => [text, combine]));
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps bracketed combine export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = bracketed(1, "angle"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:text-combine-start-char="&lt;"')) {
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
      const runs = inspect(await readFuseFile(backing, "/source.odt"));
      assert.equal(attr(runs[1]!.properties, "text-combine-start-char"), "<");
      assert.equal(attr(runs[1]!.properties, "text-combine-end-char"), ">");
      assert.deepEqual(runs.map(({text, combine}) => ({text, combine})), [
        {text: "Before ", combine: undefined}, {text: "AB CD", combine: "lines"}, {text: " After", combine: undefined}
      ]);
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
