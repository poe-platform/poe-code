import assert from "node:assert/strict";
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
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function document(kind: string, mode: string, direct = "", shared = false) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main", r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const run = (value: string, selected = "") => `<w:r><w:rPr>${selected ? `<w:rStyle w:val="${selected}"/>` : ""}<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="36"/>${direct}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const story = `<w:p>${run("Mixed Case", mode === "none" ? "" : mode === "child" ? "Child" : mode === "missing" ? "Missing" : "Effect")}${run(" Normal", mode === "all" ? "Effect" : "")}</w:p>`;
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="character" w:styleId="Unused"><w:name w:val="Unused"/></w:style><w:style w:type="character" w:styleId="Effect"><w:name w:val="Effect"/></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Effect"/></w:style></w:styles>`,
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body><w:p>${run("Body", shared ? "Child" : "")}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/>${shared ? `<w:${kind === "header" ? "footer" : "header"}Reference w:type="default" r:id="other"/>` : ""}</w:sectPr></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="story" Type="${r}/${kind}" Target="story.xml"/>${shared ? `<Relationship Id="other" Type="${r}/${kind === "header" ? "footer" : "header"}" Target="other.xml"/>` : ""}</Relationships>`,
    "word/story.xml": `<w:${kind === "header" ? "hdr" : "ftr"} xmlns:w="${w}">${story}</w:${kind === "header" ? "hdr" : "ftr"}>`,
    ...(shared ? {"word/other.xml": `<w:${kind === "header" ? "ftr" : "hdr"} xmlns:w="${w}">${story}</w:${kind === "header" ? "ftr" : "hdr"}>`} : {})
  }).map(([path, xml]) => [path, encode(xml)])));
}
function inspect(output: Uint8Array, kind: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const common = nodes.filter(node => node.localName === "style" && attr(node, "display-name"));
  const story = nodes.find(node => node.localName === kind)!;
  const bindings = [...elements(story)].filter(node => node.localName === "span").flatMap(node => {
    const style = common.find(style => attr(style, "name") === attr(node, "style-name"));
    return style ? [{text: text(node), name: attr(style, "display-name"), node}] : [];
  });
  return {common, bindings, nodes, text: text(story)};
}

// Recorded LibreOffice WASM 2.7.2 behavior: empty named styles retain their
// authored range so a later background edit affects only that range.
for (const kind of ["header", "footer"])
for (const mode of ["none", "first", "all", "child", "missing"])
it(`retains editable named character boundaries in ${kind} (${mode})`, async () => {
  const input = document(kind, mode), saved = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), saved);
  const output = inspect(files.get("/source.odt")!, kind), unbound = mode === "none" || mode === "missing";
  assert.equal(output.text, "Mixed Case Normal");
  assert.deepEqual(output.common.map(node => attr(node, "display-name")).sort(), unbound ? [] : mode === "child" ? ["Child", "Effect"] : ["Effect"]);
  assert.deepEqual(output.bindings.map(({text, name}) => ({text, name})), unbound ? [] : [{text: mode === "all" ? "Mixed Case Normal" : "Mixed Case", name: mode === "child" ? "Child" : "Effect"}]);
  for (const style of output.common) assert.equal(style.children.length, 0, "empty styles must not acquire paint properties");
  if (mode === "child") assert.equal(attr(output.common.find(node => attr(node, "display-name") === "Child")!, "parent-style-name"), attr(output.common.find(node => attr(node, "display-name") === "Effect")!, "name"));
  for (const binding of output.bindings) {
    const automatic = output.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(binding.node.children[0]!, "style-name"))!;
    const properties = automatic.children[0]!;
    assert.equal(attr(properties, "font-family"), "Arial");
    assert.equal(attr(properties, "font-size"), "18pt");
    assert.equal(attr(properties, "background-color"), undefined, "a named background edit must inherit");
  }
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps story named styles bounded, shared and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("header", "child", '<w:shd w:fill="008800"/>', true), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let diagnostic = "", reached = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:display-name=')) {
      reached = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      for (const kind of ["header", "footer"]) {
        const output = inspect(await readFuseFile(backing, "/source.odt"), kind);
        assert.deepEqual(output.common.map(node => attr(node, "display-name")).sort(), ["Child", "Effect"], "body and stories share one definition per source style");
        assert.equal(output.bindings[0]?.text, "Mixed Case");
        const automatic = output.nodes.find(node => node.localName === "style" && attr(node, "name") === attr(output.bindings[0]!.node.children[0]!, "style-name"))!;
        assert.equal(attr(automatic.children[0]!, "background-color"), "#008800", "direct background still overrides the named style");
      }
    } else {
      if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"), diagnostic);}
      else await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    if (mode !== "input limit") assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await backing.destroy();}
});
