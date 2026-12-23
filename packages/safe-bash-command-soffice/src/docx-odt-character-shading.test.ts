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
const shading = (fill: string) => `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>`;
function document(mode: string, property = "shading") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paint = (fill: string) => property === "shading" ? shading(fill) : `<w:highlight w:val="${fill === "auto" ? "none" : "yellow"}"/>`;
  return createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Effect"><w:name w:val="Effect"/><w:rPr>${paint(mode === "parent-off" ? "auto" : "FFFF00")}</w:rPr></w:style><w:style w:type="character" w:styleId="Child"><w:name w:val="Child"/><w:basedOn w:val="Effect"/>${mode === "child-off" ? `<w:rPr>${paint("auto")}</w:rPr>` : ""}</w:style></w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body><w:p><w:r><w:rPr><w:rStyle w:val="${mode.startsWith("child") ? "Child" : "Effect"}"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/><w:i/>${mode === "direct-same" ? paint("FFFF00") : mode === "direct-off" ? paint("auto") : mode === "highlight" ? '<w:highlight w:val="cyan"/>' : ""}</w:rPr><w:t>Mixed Case</w:t></w:r><w:r><w:t xml:space="preserve"> Normal</w:t></w:r></w:p></w:body></w:document>`)
  });
}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  const common = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))].filter(node => node.localName === "style" && attr(node, "display-name"));
  const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const body = nodes.find(node => node.localName === "body")!;
  const spans = [...elements(body)].filter(node => node.localName === "span");
  const bound = spans.find(node => common.some(style => attr(style, "name") === attr(node, "style-name")))!;
  const automatic = nodes.find(node => node.localName === "style" && attr(node, "name") === attr(bound.children[0]!, "style-name"))!;
  const parent = common.find(node => attr(node, "display-name") === "Effect")!;
  const child = common.find(node => attr(node, "display-name") === "Child");
  const background = (style: XmlElement | undefined) => style?.children[0] && attr(style.children[0], "background-color");
  return {common, parent, child, bound, automatic, background, body};
}

// Recorded LibreOffice WASM 2.7.2: w:shd belongs to the named style;
// w:highlight stays separate. Direct equal colors and transparent resets survive edits.
for (const property of ["shading", "highlight"])
for (const mode of ["inherited", "child", "direct-same", "direct-off", "child-off", "parent-off", "highlight"])
it(`keeps character ${property} ownership editable (${mode})`, async () => {
  const input = document(mode, property), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), original);
  const output = inspect(files.get("/source.odt")!);
  assert.equal(output.background(output.parent), property === "shading" ? mode === "parent-off" ? "transparent" : "#ffff00" : undefined);
  if (mode.startsWith("child")) {
    assert.ok(output.child);
    assert.equal(attr(output.child, "parent-style-name"), attr(output.parent, "name"));
    assert.equal(output.background(output.child), property === "shading" && mode === "child-off" ? "transparent" : undefined);
  }
  const direct = output.background(output.automatic);
  assert.equal(direct, mode === "highlight" ? "#00ffff" : property === "highlight" ? mode === "direct-same" ? "#ffff00" : undefined : mode === "direct-same" ? "#ffff00" : mode === "direct-off" ? "transparent" : undefined);
  if (property === "shading") {
    const edited = {...output.parent.children[0]!, attributes: output.parent.children[0]!.attributes.map(attribute => attribute.localName === "background-color" ? {...attribute, value: "#00ff00"} : attribute)};
    assert.equal(direct ?? output.background(output.child) ?? attr(edited, "background-color"), mode === "highlight" ? "#00ffff" : mode === "direct-same" ? "#ffff00" : ["direct-off", "child-off"].includes(mode) ? "transparent" : "#00ff00");
  }
  const text = (node: XmlElement): string => node.localName === "s" ? " " : node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
  assert.equal(text(output.body), "Mixed Case Normal");
  assert.equal(text(output.bound), "Mixed Case");
  for (const [name, value] of [["font-family", "Arial"], ["font-size", "12pt"], ["font-style", "italic"]]) assert.equal(attr(output.automatic.children[0]!, name!), value);
});

for (const mode of ["file", "command", "storage", "cancel storage", "cancel publication", "input limit", "output limit"])
it(`keeps named shading conversion bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = document("child"), saved = encode("previous ODT"), scratch = new Set<unknown>();
  let opened = 0, diagnostic = "", reached = false;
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
      const output = inspect(await readFuseFile(backing, "/source.odt"));
      assert.equal(output.background(output.parent), "#ffff00");
      assert.equal(output.background(output.automatic), undefined);
      assert.equal(attr(output.child!, "parent-style-name"), attr(output.parent, "name"));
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
