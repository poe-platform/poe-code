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
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-character-rotation/${name}.docx`, import.meta.url)));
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
  const allStyles = [...content, ...styles].filter(node => node.localName === "style");
  function rotation(style: XmlElement | undefined): string | undefined {
    if (!style) return undefined;
    const properties = style.children.find(node => node.localName === "text-properties");
    return (properties && attr(properties, "text-rotation-angle")) ?? rotation(allStyles.find(node => attr(node, "name") === attr(style, "parent-style-name")));
  }
  function* runs(node: XmlElement, inherited?: string): Generator<{text: string; rotation: string | undefined; properties: XmlElement}> {
    const style = allStyles.find(candidate => attr(candidate, "name") === attr(node, "style-name"));
    const resolved = rotation(style) ?? inherited;
    if (node.localName === "span" && !node.children.some(child => child.localName === "span")) {
      yield {text: text(node), rotation: resolved, properties: style!.children.find(child => child.localName === "text-properties")!};
    } else for (const child of node.children) yield* runs(child, resolved);
  }
  return [...runs(content.find(node => node.localName === "body")!)];
}

// Recorded LibreOffice WASM 2.7.2 properties for vert=1 and explicit vert=0.
for (const [kind, rotation] of [["rotate-0", "0"], ["rotate-1", "90"]] as const)
it(`preserves ${kind} character rotation in ODT`, async () => {
  const input = fixture(kind), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const runs = inspect(files.get("/source.odt")!);
  assert.deepEqual(runs.map(({text, rotation}) => ({text, rotation})), [
    {text: "Before ", rotation: undefined}, {text: "AB CD", rotation}, {text: " After", rotation: undefined}
  ]);
  assert.equal(attr(runs[1]!.properties, "text-rotation-scale"), "line-height");
  for (const run of runs) {
    assert.equal(attr(run.properties, "font-family"), "Arial");
    assert.equal(attr(run.properties, "font-size"), "12pt");
  }
});

it("keeps inherited rotation, explicit resets and surrounding Unicode in streamed table cells", async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Before ", "", undefined],
    [" café  🙂 ".repeat(2000), '<w:rStyle w:val="Child"/>', "90"],
    // Recorded LibreOffice WASM 2.7.2 keeps rotation for unrelated layout fields.
    ["Omitted", '<w:rStyle w:val="Child"/><w:eastAsianLayout/>', "90"],
    ["Id", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:id="1"/>', "90"],
    ["Combine", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:combine="0"/>', "90"],
    ["Brackets", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:combineBrackets="none"/>', "90"],
    ["Compression", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:vertCompress="0"/>', "0"],
    ["Between", "", undefined],
    ["Reset", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:vert="0"/>', "0"],
    ["Rotated", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:vert="1"/>', "90"],
    [" After", "", undefined]
  ] as const;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:tbl><w:tr><w:tc><w:p>${cases.map(([text, properties]) => `<w:r><w:rPr>${properties}<w:rFonts w:ascii="Arial"/><w:b/><w:i/><w:color w:val="123456"/><w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`).join("")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Rotated"><w:rPr><w:eastAsianLayout w:vert="1"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Rotated"/></w:style></w:styles>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const runs = inspect(files.get("/source.odt")!);
  assert.equal(runs.map(run => run.text).join(""), cases.map(([text]) => text).join(""));
  assert.deepEqual(runs.flatMap(run => Array.from(run.text, () => run.rotation)), cases.flatMap(([text, , rotation]) => Array.from(text, () => rotation)));
  for (const {properties} of runs) {
    for (const [name, value] of [["font-weight", "bold"], ["font-style", "italic"], ["color", "#123456"], ["font-family", "Arial"], ["font-size", "12pt"]]) assert.equal(attr(properties, name!), value);
  }
});

for (const [vert, angle] of [["1", "90"], ["0", "0"]] as const)
it(`preserves inherited rotation ${vert} through unrelated direct and character-style settings`, async () => {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const cases = [
    ["Inherited", "", "90"],
    ["Styled", '<w:rStyle w:val="Child"/>', angle],
    ["Empty", '<w:rStyle w:val="Child"/><w:eastAsianLayout/>', angle],
    ["Id", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:id="1"/>', angle],
    ["Combine", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:combine="0"/>', angle],
    ["Brackets", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:combineBrackets="none"/>', angle],
    ["Compression", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:vertCompress="0"/>', "0"],
    ["Reset", '<w:rStyle w:val="Child"/><w:eastAsianLayout w:vert="0"/>', "0"],
    ["Resumed", "", "90"]
  ] as const;
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p>${cases.map(([text, properties]) => `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:eastAsianLayout w:vert="1"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="character" w:styleId="Base"><w:rPr><w:eastAsianLayout w:vert="${vert}"/></w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Base"/><w:rPr><w:eastAsianLayout w:id="1" w:combine="0" w:combineBrackets="none"/></w:rPr></w:style></w:styles>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const runs = inspect(files.get("/source.odt")!);
  assert.equal(runs.map(run => run.text).join(""), cases.map(([text]) => text).join(""));
  assert.deepEqual(runs.flatMap(run => Array.from(run.text, () => run.rotation)), cases.flatMap(([text, , rotation]) => Array.from(text, () => rotation)));
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps rotation export bounded and publication atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("rotate-1"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:text-rotation-angle="90"')) {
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
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")).map(({text, rotation}) => ({text, rotation})), [
        {text: "Before ", rotation: undefined}, {text: "AB CD", rotation: "90"}, {text: " After", rotation: undefined}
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
